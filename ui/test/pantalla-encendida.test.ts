import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { load } from './support/isolated.ts'

/** The phone's screen, kept on while a file comes or the live window moves (api/screen-on.ts). */

function phone(available = true) {
  const said: boolean[] = []
  const screen = load<typeof import('../src/api/screen-on.ts')>('api/screen-on.ts', {
    '@capacitor/core': {
      Capacitor: { isNativePlatform: () => available, isPluginAvailable: (name: string) => available && name === 'FaroScreen' },
      registerPlugin: () => ({ stayOn: async ({ on }: { on: boolean }) => void said.push(on) }),
    },
  }, { window: { setTimeout } })
  return { said, ...screen }
}

test('the screen stays on until the last of those who hold it lets go, each once', () => {
  const p = phone()
  assert.deepEqual(p.said, [false], 'a page loaded again takes back what the one before it held')
  const file = p.keepScreenOn()
  const other = p.keepScreenOn()
  file()
  file()
  assert.deepEqual(p.said, [false, true])
  other()
  assert.deepEqual(p.said, [false, true, false])
  p.keepScreenOn()
  assert.deepEqual(p.said, [false, true, false, true])
})

test('the live window holds it while its picture changes, and for a minute after', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const p = phone()
    p.watching('one')
    mock.timers.tick(50_000)
    p.watching('two')
    mock.timers.tick(50_000)
    assert.deepEqual(p.said, [false, true])
    // The same picture sent again is nothing moving.
    p.watching('two')
    mock.timers.tick(10_000)
    assert.deepEqual(p.said, [false, true, false])
    p.watching('two')
    assert.deepEqual(p.said, [false, true, false, true])
  } finally {
    mock.timers.reset()
  }
})

test('where there is no such switch (the Mac, a browser) nothing is asked', () => {
  const p = phone(false)
  p.keepScreenOn()()
  p.watching('one')
  assert.deepEqual(p.said, [])
})

test('both apps have the switch, and the live window works it with each picture it shows', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const ios = read('../../mobile/ios/App/App/AppDelegate.swift')
  assert.match(ios, /registerPluginInstance\(FaroScreenPlugin\(\)\)/)
  assert.match(ios, /isIdleTimerDisabled = on/)
  assert.match(read('../../mobile/android/app/src/main/java/com/faro/mobile/MainActivity.java'), /registerPlugin\(FaroScreenPlugin\.class\);/)
  assert.match(read('../src/chat/Live.tsx'), /const onPicture = useCallback\(\(surface: LiveSurface, img: HTMLImageElement\) => \{\s*watching\(img\.src\)/)
})
