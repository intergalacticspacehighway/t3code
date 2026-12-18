# T3 Code mobile: React Native vs Nitro UI cold start (Android)

This branch makes the React Native (RN) client start as fast as the Nitro UI client.

## Setup

- Device: Pixel 9a. Release builds of both apps.
- RN: this branch. Expo SDK 58, RN 0.88.1 built from source, Hermes.
- Nitro UI: CI build from `main` at commit `6421523`, [Mobile Nitro CD run 50168561449](https://github.com/pingdotgg/t3code/actions/runs/50168561449), artifact `mobile-nitro-android-release-apk-6421523-run1604-1`. Version 1.0 (versionCode 1604). APK SHA-256: `f03dbf7ab8a1a916b1251b5729b69018ac45e031e77f7bbbc2c9668ea6df5d53`.
- Both apps connect to the same local T3 Code server, with the same data.
- 10 cold starts per app. We give the median, timed from a screen recording. RN and Nitro runs alternate in one session.
- "With profiles": each app is installed with a baseline profile from its own release build. "No profiles": a plain install.
- First server reply: a pass-through TCP proxy logs when bytes pass each way. Neither app is changed for it. Times start at the Android launch intent.

## Results

When can the user read the list? (median of 10 cold starts)

|                                     | RN                                        | Nitro                          |
| ----------------------------------- | ----------------------------------------- | ------------------------------ |
| Rows readable, with profiles        | 400–409 ms                                | 551 ms                         |
| First rows on screen, with profiles | 400–409 ms (full list in the first frame) | 384 ms (rows start to fade in) |
| Rows readable, no profiles          | 433 ms                                    | 558 ms                         |
| First rows on screen, no profiles   | 433 ms                                    | 401 ms                         |
| First reply from the server         | 674 ms                                    | 478 ms                         |

- RN shows the full list in its first frame.
- Nitro shows its first rows sooner, but they fade in, and the text becomes readable later.
- "Readable" means the text in the list reaches at least 60% of its final contrast.
- The RN range comes from two 10-run blocks, one before and one after the Nitro block.
- Both apps show the full live list at 10 s.
- A fling right after launch showed no blank rows in either app (3 runs each).

## What waits until after the first rows, and why

- Starts right after the first rows: the live connection and launch deep links.
- Waits for the first sync, at most 500 ms: Clerk, keyboard setup, sheets, voice input, background coordinators, and cache writes. Nitro uses the same rule for Clerk.
- Never waits: a screen the user opens, and row actions. Either one starts all waiting work at once.

## Where RN is still behind

- First server reply: about 195 ms. Nitro connects before it renders. RN renders first, and then loads its connection code. We are working on it.
- First pixels: about 16–33 ms, before Nitro's fade-in ends.

## Limits of this test

- One Android device, and a localhost server. No iOS, and no remote routes.
- Nitro's "readable" time includes its fade-in animation.
- The test list is short, about 12 rows.
- Not measured: warm start, time to open a chat, memory, APK size.
