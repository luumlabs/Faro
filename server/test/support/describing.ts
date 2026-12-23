type Args = Record<string, any>

/**
 * What the helper answers to `describe` (native/macctl Engine.describe), from what it says of one control: the app and
 * that control, or the app and what each of the `steps` is on.
 */
export const describing = (one: (args: Args) => any) => ({ steps, ...app }: Args) =>
  steps ? { ...one(app), steps: steps.map((s: Args) => (s.element === undefined && s.x === undefined ? null : one({ ...app, ...s }))) } : one(app)
