// Runs only in the disposable MAS bundle. Choose a real file from this test's
// own container. A native open dialog and files outside the container still
// need separate manual coverage of user-selected file access.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { WebContents } from 'electron'
import type { ServerProcess } from '../../src/server.ts'

export async function testAttachment(view: WebContents, base: ServerProcess, root: string, marker: string) {
  const name = 'Faro QA.txt'
  const file = join(root, name)
  writeFileSync(file, marker, { flag: 'wx', mode: 0o600 })
  const wait = async (condition: string, message: string) => {
    for (let i = 0; i < 120; i++) {
      if (await view.executeJavaScript('Boolean(' + condition + ')')) return
      await sleep(100)
    }
    assert.fail(message)
  }
  // Start with a local provider already set up and a first welcome in progress.
  const settings = await base.call('PATCH', '/api/settings', { onboarding: 'started' })
  assert.ok(settings.macAppSandbox && !('keepAwake' in settings) && !('macWhileLocked' in settings))
  await view.loadURL(view.getURL())
  const next = async () => {
    await wait("document.querySelector('button.wl-go:not(:disabled)')", 'Cannot continue onboarding')
    await view.executeJavaScript("document.querySelector('button.wl-go').click()")
  }
  await wait("document.querySelector('button.privacy-open')", 'Missing privacy policy before setup')
  assert.equal(await view.executeJavaScript(`(() => {
    const open = document.querySelector('button.privacy-open')
    open.focus()
    open.click()
    const sheet = document.querySelector('dialog.privacy-sheet[open]')
    if (!sheet || !sheet.contains(document.activeElement) || sheet.querySelectorAll('section p').length < 5) return false
    const bounds = sheet.getBoundingClientRect()
    if (bounds.width < 200 || bounds.height < 140 || bounds.left < 0 || bounds.right > innerWidth + 1) return false
    sheet.querySelector('header button').click()
    return !sheet.open && document.activeElement === open
  })()`), true, 'Privacy policy must open inline and return focus to the welcome screen')
  await next()
  await wait("document.querySelector('.wl-name')", 'Missing name input')
  await view.executeJavaScript(`(() => {
    const input = document.querySelector('.wl-name')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Faro QA')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await next()
  await wait("document.querySelector('.wl-go + button.link')", 'Missing local provider')
  assert.equal(await view.executeJavaScript("document.querySelector('.provider-use') === null"), true, 'Local setup must stay local')
  await next()
  // The store cannot import Apple Calendar or control the host's sleep settings.
  // There must be no additional permission screen to acknowledge here.
  await wait("document.querySelector('form.composer')", 'Unexpected extra step after local provider')
  assert.equal((await base.call('GET', '/api/settings')).onboarding, 'done')
  const selector = 'form.composer input[type="file"]:not(:disabled)'
  await wait(`document.querySelector('${selector}')`, 'Attachment picker unavailable')
  const dev = view.debugger
  dev.attach()
  try {
    const { root: doc } = await dev.sendCommand('DOM.getDocument')
    const { nodeId } = await dev.sendCommand('DOM.querySelector', { nodeId: doc.nodeId, selector })
    await dev.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] })
  } finally { dev.detach() }
  await wait(`document.querySelector('form.composer .attached-doc')?.textContent.includes('${name}')`, 'Missing document preview')
  await wait(`document.querySelector('form.composer button.send:not(:disabled)')`, 'Cannot send file')
  await view.executeJavaScript("document.querySelector('form.composer button.send').click()")
  await wait(`document.querySelector('.row.hers:not(.held,.failed,.sending)')?.textContent.includes('${name}')`, 'Missing delivery receipt')
  await wait(`[...document.querySelectorAll('.row.his')].some(row => row.textContent.includes('Faro QA document'))`, 'No answer to the document')
  assert.equal(await view.executeJavaScript("document.querySelectorAll('.row.hers').length"), 1)
  assert.equal((await base.call('GET', '/api/state')).approvals.length, 0)
}
