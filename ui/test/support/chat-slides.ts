/*
 * The slides of a deck and the contexts that tell them which message showed them and how the link to her base stands,
 * bundled together (support/render.ts `load`), so a test that draws a slide inside its message shares one copy of each
 * context with it.
 */
export { SlideBlock, sharesAnswers } from '../../src/chat/Slides.tsx'
export { VisualContext } from '../../src/chat/context.ts'
export { LinkContext } from '../../src/api/link.ts'
