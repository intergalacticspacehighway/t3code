import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

const cnCache = new Map<string, string>();

export function cn(...inputs: ClassValue[]) {
  const joined = clsx(inputs);
  if (joined === "") return "";
  const cached = cnCache.get(joined);
  if (cached !== undefined) return cached;
  const merged = twMerge(joined);
  if (cnCache.size > 512) cnCache.clear();
  cnCache.set(joined, merged);
  return merged;
}
