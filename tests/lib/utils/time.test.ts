import { expect, it } from 'vite-plus/test'

import { formatTime } from '../../../src/lib/utils/time'

it.each([
  [59.999999, '1:00'], [3599.999999, '1:00:00'],
  [59.99, '0:59'], [0, '0:00'], [3661.5, '1:01:01'], [Infinity, '0:00'],
])('writes %d s as %s', (time, text) => expect(formatTime(time)).toBe(text))
