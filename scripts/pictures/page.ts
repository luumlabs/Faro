// The page the camera opens for what is not a screen of Faro as it is: the cover, the services,
// the screens in their frames and the scene of Faro on Screen.
import { cover, shore } from './coast.ts'
import { desk } from './desk.ts'
import { compose } from './frames.ts'
import { marks } from './marks.tsx'

Object.assign(window, { cover: async (dark: boolean) => { Object.assign(window, { frame: await cover(dark) }) }, shore, compose, marks, desk, ready: true })
