// [sender timestamp minus local receipt in ms, accepted at first receipt]
export const localDeadlineCases = [
  [-100, true], [0, true], [1, true], [3, true], [4, true],
  [16, true], [17, false], [3_600_000, false],
] as const
