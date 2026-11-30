const two = (n: number) => String(n).padStart(2, "0");

/** The phone-local, 24-hour clock time of an ISO timestamp: HH:MM, or HH:MM:SS (design 6.2). */
export function formatClock(iso: string, withSeconds = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return withSeconds ? "--:--:--" : "--:--";
  const hm = `${two(date.getHours())}:${two(date.getMinutes())}`;
  return withSeconds ? `${hm}:${two(date.getSeconds())}` : hm;
}
