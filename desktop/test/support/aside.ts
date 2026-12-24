/** The pages read apart (src/aside-reader.ts), with what they are given, for whoever tests the rest of the browser: none is opened. */
export const noAsides = {
  netBusy: () => false,
  wordsOnly: new Set<number>(),
  NOBODY: 'faro-aside',
  AsideReader: class {
    async read() { return { failed: 'stopped' } }
    close() {}
    leave() {}
    stop() {}
  },
}
