// Formats a cooking time given in seconds.
export function formatTime(seconds) {
  return `${Math.round(seconds / 60)} min`;
}
