package expo.modules.t3nativecontrols

import android.util.Base64
import org.json.JSONObject
import java.io.BufferedInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

internal data class PrefetchedHttpEntry(
  val status: Int,
  val body: String,
  val contentType: String,
  val expiresAtMs: Long,
) {
  fun toMap(): Map<String, Any> = mapOf(
    "status" to status,
    "body" to body,
    "contentType" to contentType,
  )
}

/**
 * Runs cold-launch descriptor GETs, DPoP websocket-ticket POST, and WebSocket upgrade DPoP
 * proof signing completely off the JS thread on a background IO pool so the network handshake
 * overlaps with React rendering and JS module initialization.
 */
internal object T3StartupPrefetch {
  private val ioPool = Executors.newCachedThreadPool { runnable ->
    Thread(runnable, "t3-startup-prefetch").apply { isDaemon = true }
  }

  private val getEntries = ConcurrentHashMap<String, CompletableFuture<PrefetchedHttpEntry?>>()
  private val postEntries = ConcurrentHashMap<String, CompletableFuture<PrefetchedHttpEntry?>>()
  private val upgradeProofs = ConcurrentHashMap<String, Pair<String, Long>>()

  private fun base64Url(bytes: ByteArray): String =
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

  private fun sha256Base64Url(value: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(value.toByteArray(StandardCharsets.UTF_8))
    return base64Url(digest)
  }

  private fun buildDpopProof(
    method: String,
    htu: String,
    accessToken: String,
    privateKey: ByteArray,
    publicJwkJson: String,
  ): String {
    val headerJson = """{"typ":"dpop+jwt","alg":"ES256","jwk":$publicJwkJson}"""
    val header = base64Url(headerJson.toByteArray(StandardCharsets.UTF_8))
    val ath = sha256Base64Url(accessToken)
    val payloadObj = JSONObject().apply {
      put("htm", method)
      put("htu", htu)
      put("jti", UUID.randomUUID().toString())
      put("iat", System.currentTimeMillis() / 1_000L)
      put("ath", ath)
    }
    val payload = base64Url(payloadObj.toString().toByteArray(StandardCharsets.UTF_8))
    val signingInput = "$header.$payload".toByteArray(StandardCharsets.UTF_8)
    val signature = T3DpopKeys.sign(privateKey, signingInput)
    return "$header.$payload.${base64Url(signature)}"
  }

  private fun executeHttp(
    urlStr: String,
    method: String,
    headers: Map<String, String> = emptyMap(),
    ttlMs: Long,
  ): PrefetchedHttpEntry? {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = method
        connectTimeout = 5_000
        readTimeout = 5_000
        instanceFollowRedirects = true
        for ((k, v) in headers) setRequestProperty(k, v)
        if (method == "POST") {
          setFixedLengthStreamingMode(0)
          doOutput = true
        }
      }
      val status = conn.responseCode
      val stream = if (status in 200..299) conn.inputStream else conn.errorStream
      val body = if (stream != null) {
        BufferedInputStream(stream).use { it.readBytes().toString(StandardCharsets.UTF_8) }
      } else {
        ""
      }
      val contentType = conn.contentType ?: "application/json"
      PrefetchedHttpEntry(
        status = status,
        body = body,
        contentType = contentType,
        expiresAtMs = System.currentTimeMillis() + ttlMs,
      )
    } catch (_: Throwable) {
      null
    } finally {
      conn?.disconnect()
    }
  }

  fun start(
    descriptorUrls: List<String>,
    dpopBaseUrl: String?,
    wsUpgradeHtu: String?,
    accessToken: String?,
    privateKey: ByteArray?,
    publicJwkJson: String?,
  ) {
    for (url in descriptorUrls) {
      val future = CompletableFuture<PrefetchedHttpEntry?>()
      if (getEntries.putIfAbsent(url, future) == null) {
        ioPool.execute {
          val entry = executeHttp(url, "GET", ttlMs = 8_000L)
          if (entry == null) getEntries.remove(url, future)
          future.complete(entry)
        }
      }
    }

    if (dpopBaseUrl != null && accessToken != null && privateKey != null && publicJwkJson != null) {
      val ticketUrl = "$dpopBaseUrl/api/auth/websocket-ticket/rpc"
      val future = CompletableFuture<PrefetchedHttpEntry?>()
      if (postEntries.putIfAbsent(ticketUrl, future) == null) {
        val keyCopy = privateKey.copyOf()
        ioPool.execute {
          try {
            val ticketProof = buildDpopProof("POST", ticketUrl, accessToken, keyCopy, publicJwkJson)
            val entry = executeHttp(
              urlStr = ticketUrl,
              method = "POST",
              headers = mapOf(
                "Authorization" to "DPoP $accessToken",
                "DPoP" to ticketProof,
              ),
              ttlMs = 12_000L,
            )
            if (entry != null && entry.status in 200..299) {
              // Pre-sign the WebSocket upgrade DPoP proof immediately on this IO thread.
              if (wsUpgradeHtu != null) {
                runCatching {
                  val ticket = JSONObject(entry.body).optString("ticket", "")
                  if (ticket.isNotEmpty()) {
                    val upgradeProof =
                      buildDpopProof("GET", wsUpgradeHtu, ticket, keyCopy, publicJwkJson)
                    upgradeProofs["$wsUpgradeHtu|$ticket"] =
                      upgradeProof to (System.currentTimeMillis() + 12_000L)
                  }
                }
              }
              future.complete(entry)
            } else {
              postEntries.remove(ticketUrl, future)
              future.complete(null)
            }
          } catch (_: Throwable) {
            postEntries.remove(ticketUrl, future)
            future.complete(null)
          }
        }
      }
    }
  }

  fun takeGetSync(url: String): Map<String, Any>? {
    val future = getEntries[url] ?: return null
    if (!future.isDone) return null
    val entry = runCatching { future.getNow(null) }.getOrNull() ?: return null
    if (System.currentTimeMillis() > entry.expiresAtMs) {
      getEntries.remove(url, future)
      return null
    }
    return entry.toMap()
  }

  fun takeGetAwait(url: String): Map<String, Any>? {
    val future = getEntries[url] ?: return null
    val entry = runCatching { future.get() }.getOrNull() ?: return null
    if (System.currentTimeMillis() > entry.expiresAtMs) {
      getEntries.remove(url, future)
      return null
    }
    return entry.toMap()
  }

  fun hasPostSync(url: String): Boolean {
    val future = postEntries[url] ?: return false
    if (!future.isDone) return true
    val entry = runCatching { future.getNow(null) }.getOrNull()
    if (entry == null || System.currentTimeMillis() > entry.expiresAtMs) {
      postEntries.remove(url, future)
      return false
    }
    return true
  }

  fun takePostSync(url: String): Map<String, Any>? {
    val future = postEntries[url] ?: return null
    if (!future.isDone) return null
    postEntries.remove(url, future)
    val entry = runCatching { future.getNow(null) }.getOrNull() ?: return null
    if (System.currentTimeMillis() > entry.expiresAtMs) return null
    return entry.toMap()
  }

  fun takePostAwait(url: String): Map<String, Any>? {
    val future = postEntries.remove(url) ?: return null
    val entry = runCatching { future.get() }.getOrNull() ?: return null
    if (System.currentTimeMillis() > entry.expiresAtMs) return null
    return entry.toMap()
  }

  fun takeUpgradeProofSync(htu: String, ticket: String): String? {
    val pair = upgradeProofs.remove("$htu|$ticket") ?: return null
    if (System.currentTimeMillis() > pair.second) return null
    return pair.first
  }
}
