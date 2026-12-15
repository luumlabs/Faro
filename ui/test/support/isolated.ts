import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

/** Execute one source module with in-memory dependencies and a minimal JSX runtime. */
export function load<T extends object = Record<string, any>>(file: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
  const module = { exports: {} as T }
  const source = readFileSync(new URL('../../src/' + file, import.meta.url), 'utf8')
  const { code } = transformSync(source, {
    loader: 'tsx', format: 'cjs', jsx: 'automatic', define: { 'import.meta.env.DEV': 'false' },
  })
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  runInNewContext(code, {
    module, exports: module.exports, AbortController, Date, setTimeout, clearTimeout, setInterval, clearInterval,
    require: (name: string) => name === 'react/jsx-runtime' ? { jsx, jsxs: jsx } : dependencies[name] ?? {},
    ...globals,
  }, { filename: file })
  return module.exports
}
