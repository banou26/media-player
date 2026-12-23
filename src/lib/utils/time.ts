export const formatTime = (time: number | undefined): string => {
  if (time === undefined || !Number.isFinite(time)) return '0:00'

  // loaded to its end, a film of a minute can be 59.999999 s long
  const total = Math.floor(time + 0.001)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  // If there are hours, include them in the format
  if (hours > 0) {
    return `${hours}:${minutes < 10 ? '0' : ''}${minutes}:${seconds < 10 ? '0' : ''}${seconds}`
  }
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`
}

export const formatMediaTime = (currentTime: number, duration: number | undefined): string => {
  return `${formatTime(currentTime)} / ${formatTime(duration)}`
}