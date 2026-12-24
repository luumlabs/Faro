/** The Mac app as the panel's page sees it, in its frame: there is no Mac behind, and its microphone is a tone nobody hears. */
export function madeMac(connection: { baseUrl: string; token: string }, locale: string): void {
  if (window === top) return
  const nothing = () => () => undefined
  MediaDevices.prototype.getUserMedia = async () => {
    const tone = new AudioContext(), oscillator = tone.createOscillator(), gain = tone.createGain(), output = tone.createMediaStreamDestination()
    gain.gain.value = 0
    oscillator.connect(gain).connect(output)
    oscillator.start()
    Object.assign(window, { voice: gain.gain })
    return output.stream
  }
  Object.assign(window, {
    faroDesktop: {
      platform: 'desktop', locale, connection: async () => connection, claimVoice: async () => true, askMicrophone: async () => true,
      onVoiceTaken: nothing, onCommand: nothing, onTailnet: nothing, setShellState: nothing, noticeContext: nothing, setBadge: nothing, setTheme: nothing, openMain: nothing,
      companion: async (name: string, what: any) => {
        if (name === 'ready') return { open: false, write: false }
        if (name === 'light') (parent as any).light?.(what)
        return name === 'pcm'
      },
      onCompanion: (hear: (event: object) => void) => {
        Object.assign(window, { hearPanel: hear })
        return () => undefined
      },
    },
  })
}
