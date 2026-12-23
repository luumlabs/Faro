/*
 * Her conversations come to her screens a page at a time (server/src/agents/sheet.ts lists them, ui/src/chat/Sessions.tsx
 * asks for the next one as she nears the end).
 */

export const SHEET_PAGE = 50

/** Where a page ends, for the next one. */
export const cursorOf = (c: { id: string; updatedAt: string }): string => `${c.updatedAt} ${c.id}`
