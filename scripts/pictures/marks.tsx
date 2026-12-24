// Services as the app draws them (ui/src/art/marks.ts), in a row with their names.
import { createRoot } from 'react-dom/client'
import { Mark } from '../../ui/src/art/Marks.tsx'
import type { BrandId } from '../../ui/src/art/marks.ts'
import '../../ui/src/styles/tokens.css'

export const ROWS = {
  models: { ollama: 'Ollama', lmstudio: 'LM Studio', omlx: 'oMLX', splash: 'Splash', anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', deepseek: 'DeepSeek' },
  apps: { gmail: 'Gmail', gcal: 'Calendar', gdrive: 'Drive', notion: 'Notion', github: 'GitHub', slack: 'Slack', outlook: 'Outlook', homeassistant: 'Home Assistant' },
} satisfies Record<string, Partial<Record<BrandId, string>>>

export async function marks(row: keyof typeof ROWS, dark: boolean): Promise<void> {
  document.body.className = document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  createRoot(document.body).render(
    <div className="marks">
      {Object.entries(ROWS[row]).map(([id, name]) => <span key={id}><Mark mark={{ kind: 'brand', id: id as BrandId }} />{name}</span>)}
    </div>,
  )
  await new Promise((drawn) => setTimeout(drawn, 300))
}
