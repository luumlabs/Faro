import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractText, type ReadOptions } from '../src/services/attachment-text.ts'
import { checkFiles, FILE_TEXT_KEPT } from '../src/services/attachments.ts'
import { zip } from './support/zip.ts'

const linux: ReadOptions = { platform: 'linux', hasTextutil: true, findPdfReader: () => undefined }
const read = (ext: string, data: Buffer | string, opts: ReadOptions = linux) => {
  const [file] = checkFiles([{ name: 'example.' + ext, data: Buffer.from(data).toString('base64') }])
  return extractText(file!, opts)
}
const ok = (text: string) => ({ read: 'ok', text })
const failed = { read: 'failed', text: '' }
const empty = { read: 'empty', text: '' }
const unavailable = { read: 'unavailable', text: '' }
const main = 'word/document.xml'
const document = (body: string) => '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>'
const paragraph = (text: string) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>'
const docx = (body: string) => zip({ [main]: document(body) })

test('DOCX keeps runs together, decodes entities and preserves paragraphs, tabs, breaks and cells', async () => {
  const body = '<w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>Caf&#233; &amp; </w:t><w:t xml:space="preserve">thé</w:t><w:tab/><w:t>&lt;3&gt;</w:t><w:br/><w:t>&#x1F331;</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc>' + paragraph('uno') + '</w:tc><w:tc>' + paragraph('dos') + '</w:tc></w:tr></w:tbl>' + paragraph('fin')
  assert.deepEqual(await read('docx', docx(body)), ok('Café & thé\t<3>\n🌱\nuno\tdos\nfin'))
  assert.deepEqual(await read('docx', docx(paragraph('uno') + '<w:p/>' + paragraph('dos'))), ok('uno\n\ndos'))
  assert.deepEqual(await read('docx', docx('<w:p/>')), empty)
})

test('ODT reads headings, styled spans, explicit spaces, CDATA and table cells from a stored part', async () => {
  const content = `<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:b="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
    <o:body><o:text><t:h>Lista</t:h><t:p>Caf<t:span>é</t:span><t:s t:c='2'/>&amp;<t:tab/>té<t:line-break/>hoy</t:p>
    <b:table><b:table-row><b:table-cell><t:p><![CDATA[<uno>]]></t:p></b:table-cell><b:table-cell><t:p>dos</t:p></b:table-cell>
    </b:table-row></b:table></o:text></o:body></o:document-content>`
  assert.deepEqual(await read('odt', zip({ 'content.xml': content, 'styles.xml': 'ignored' }, false)), ok('Lista\nCafé  &\tté\nhoy\n<uno>\tdos'))
})

test('streamed ZIP parts use the directory when the local header has no sizes', async () => {
  const data = docx(paragraph('stream'))
  const end = data.length - 22
  const dir = data.readUInt32LE(end + 16)
  const descriptor = Buffer.alloc(16)
  descriptor.writeUInt32LE(0x08074b50)
  data.copy(descriptor, 4, 14, 26)
  data.fill(0, 14, 26)
  data.writeUInt16LE(8, 6)
  data.writeUInt16LE(8, dir + 8)
  data.writeUInt32LE(dir + descriptor.length, end + 16)
  assert.deepEqual(await read('docx', Buffer.concat([data.subarray(0, dir), descriptor, data.subarray(dir)])), ok('stream'))
})

test('the ZIP directory refuses excessive entry counts, and the text part an implausible ratio or size', async () => {
  const many = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => ['part' + i, '']))
  assert.deepEqual(await read('docx', zip({ [main]: document(paragraph('ok')), ...many }, false)), failed)
  assert.deepEqual(await read('docx', docx(paragraph('a'.repeat(400_000)))), failed)
  // Sizes as the directory and the local header both say them: the first entry is the text part, the second another.
  const declare = (data: Buffer, second: boolean, size: number) => {
    const first = data.readUInt32LE(data.length - 6)
    const entry = second ? first + 46 + main.length : first
    for (const field of [entry + 24, data.readUInt32LE(entry + 42) + 22]) data.writeUInt32LE(size, field)
    return data
  }
  assert.deepEqual(await read('docx', declare(zip({ [main]: document(paragraph('ok')) }, false), false, 41 * 1024 * 1024)), failed)
})

test('a part that is never read (a picture, a video) may be of any size, and the text still comes', async () => {
  const first = zip({ [main]: document(paragraph('el texto')), 'word/media/video.mp4': 'x'.repeat(50_000) })
  const at = first.readUInt32LE(first.length - 6) + 46 + main.length
  for (const field of [at + 24, first.readUInt32LE(at + 42) + 22]) first.writeUInt32LE(41 * 1024 * 1024, field)
  assert.deepEqual(await read('docx', first), ok('el texto'))
  // A picture that deflates to almost nothing (a blank bitmap) is no bomb: it is never inflated.
  assert.deepEqual(await read('docx', zip({ [main]: document(paragraph('el texto')), 'word/media/blank.bmp': Buffer.alloc(2_000_000) })), ok('el texto'))
})

test('what a document holds aside from its text as it reads now stays out of it', async () => {
  const mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
  const box = (text: string) => '<w:txbxContent>' + paragraph(text) + '</w:txbxContent>'
  const body = paragraph('antes') +
    `<w:p><w:r><mc:AlternateContent ${mc}><mc:Choice Requires="wps">${box('en la caja')}</mc:Choice><mc:Fallback>${box('en la caja')}</mc:Fallback></mc:AlternateContent></w:r></w:p>` +
    '<w:p><w:moveFrom><w:r><w:t>movido</w:t></w:r></w:moveFrom><w:del><w:r><w:t>borrado</w:t></w:r></w:del><w:ins><w:r><w:t>nuevo</w:t></w:r></w:ins></w:p>' +
    '<w:p><w:moveTo><w:r><w:t>movido</w:t></w:r></w:moveTo></w:p>'
  // The text box is a block of its own inside its paragraph: a blank line after it.
  assert.deepEqual(await read('docx', docx(body)), ok('antes\nen la caja\n\nnuevo\nmovido'))
  const content = `<o:document-content xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><o:body><o:text>` +
    '<t:tracked-changes><t:changed-region t:id="c1"><t:deletion><t:p>borrado</t:p></t:deletion></t:changed-region></t:tracked-changes>' +
    '<t:p>queda<o:annotation><dc:creator>Alguien</dc:creator><t:p>un comentario</t:p></o:annotation> así</t:p>' +
    '</o:text></o:body></o:document-content>'
  assert.deepEqual(await read('odt', zip({ 'mimetype': 'application/vnd.oasis.opendocument.text', 'content.xml': content })), ok('queda así'))
})

test('the ZIP reader refuses offsets outside each region, truncated entries and encrypted entries', async () => {
  for (const change of [
    (b: Buffer, d: number) => b.writeUInt32LE(0xffffffff, d + 42),
    (b: Buffer, d: number) => b.writeUInt32LE(d - 1, d + 42),
    (b: Buffer, d: number) => b.writeUInt32LE(d + 1, b.length - 6),
    (b: Buffer, d: number) => b.writeUInt16LE(0xffff, d + 28),
    (b: Buffer) => b.writeUInt16LE(0xffff, 28),
    (b: Buffer, d: number) => { b.writeUInt32LE(b.length, 18); b.writeUInt32LE(b.length, d + 20) },
    (b: Buffer, d: number) => b.writeUInt16LE(1, d + 8),
    (b: Buffer) => b.writeUInt16LE(1, 6),
    (b: Buffer, d: number) => { b.writeUInt16LE(1, 6); b.writeUInt16LE(1, d + 8) },
  ]) {
    const data = docx(paragraph('text'))
    change(data, data.readUInt32LE(data.length - 6))
    assert.deepEqual(await read('docx', data), failed)
  }
})

test('stored and deflated bytes must match the declared size and checksum', async () => {
  for (const deflate of [false, true]) {
    for (const declared of [0, 11, 3000]) {
      const data = zip({ [main]: document(paragraph('a'.repeat(1000))) }, deflate)
      data.writeUInt32LE(declared, 22)
      data.writeUInt32LE(declared, data.readUInt32LE(data.length - 6) + 24)
      assert.deepEqual(await read('docx', data), failed)
    }
    const corrupt = zip({ [main]: document('') }, deflate)
    corrupt.writeUInt32LE(0, 14)
    corrupt.writeUInt32LE(0, corrupt.readUInt32LE(corrupt.length - 6) + 16)
    assert.deepEqual(await read('docx', corrupt), failed)
  }
})

test('padding and overlapping parts cannot disguise how much compressed input was read', async () => {
  const data = docx(paragraph('a'.repeat(400_000)))
  const dir = data.readUInt32LE(data.length - 6)
  const padding = Buffer.alloc(4000)
  const size = data.readUInt32LE(18) + padding.length
  data.writeUInt32LE(size, 18)
  data.writeUInt32LE(size, dir + 20)
  data.writeUInt32LE(dir + padding.length, data.length - 6)
  assert.deepEqual(await read('docx', Buffer.concat([data.subarray(0, dir), padding, data.subarray(dir)])), failed)

  // Point a directory record into the contents of an earlier, stored entry.
  const inner = docx(paragraph('inside'))
  const innerDir = inner.readUInt32LE(inner.length - 6)
  const outer = zip({ container: inner.subarray(0, innerDir) }, false)
  const record = inner.subarray(innerDir, inner.length - 22)
  record.writeUInt32LE(30 + 'container'.length, 42)
  const end = outer.subarray(outer.length - 22)
  end.writeUInt16LE(2, 8)
  end.writeUInt16LE(2, 10)
  end.writeUInt32LE(end.readUInt32LE(12) + record.length, 12)
  assert.deepEqual(await read('docx', Buffer.concat([outer.subarray(0, outer.length - 22), record, end])), failed)
})

test('missing parts, malformed XML and entity declarations fail without returning partial text', async () => {
  assert.deepEqual(await read('docx', zip({ 'other.xml': '<w/>' })), failed)
  for (const xml of [document(paragraph('ok')) + '<w:second/>', document('<w:p>'), document('<w:r></w:p>'),
    document('<?xml version="1.0"?>'), document('<??>'), document('<w:p x="unterminated>'), document('<w:p x="a" x="b"/>'), document('<!--'), document('<w:p><![CDATA['),
    document(paragraph('&#x110000;')), document(paragraph('&external;')), '<!DOCTYPE doc>' + document(''),
    '<wrong/>', document('<w:p>'.repeat(300) + '</w:p>'.repeat(300))]) {
    assert.deepEqual(await read('docx', zip({ [main]: xml })), failed)
  }
})

test('RTF scopes formatting, code pages and Unicode fallback by group', async () => {
  const data = String.raw`{\rtf1\ansi\ansicpg1252 Caf\'e9 \'80 {\b gras}\tab \uc2\u945\'3f?{\uc0\u946}\u947??\line \u-10179??\u-8704??\par \{fin\}\\}`
  assert.deepEqual(await read('rtf', data), ok('Café € gras\tαβγ\n😀\n{fin}\\'))
  assert.deepEqual(await read('rtf', String.raw`{\rtf1\ansicpg1250 \'8a{\ansicpg1251\'c0}\'8a}`), ok('ŠАŠ'))
  assert.deepEqual(await read('rtf', String.raw`{\rtf1\uc1\u233e\u233\~\uc0\u233 x}`), ok('éééx'))
})

test('RTF keeps a table’s cells and rows apart, and a new section or page on a line of its own', async () => {
  const row = String.raw`\trowd\cellx1000\cellx2000 \intbl Nombre\cell Edad\cell\row`
  assert.deepEqual(await read('rtf', String.raw`{\rtf1 ` + row + String.raw` \intbl Ana\cell 30\cell\row fin\sect otra\page \'faltima}`), ok('Nombre\tEdad\nAna\t30\nfin\notra\núltima'))
})

test('RTF skips nested destinations and counts binary bytes without treating them as groups', async () => {
  const hidden = ['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerr', 'footerf', '*\\unknown']
    .map((dest) => '{\\' + dest + ' hidden{inner}}').join('')
  assert.deepEqual(await read('rtf', '{\\rtf1 begin' + hidden + String.raw`{\pict\bin4 }{\x}end}`), ok('beginend'))
  assert.deepEqual(await read('rtf', '{\\rtf1' + hidden + '}'), empty)
})

test('RTF rejects unbalanced groups, invalid escapes and truncated binary or Unicode controls', async () => {
  for (const rtf of [String.raw`{\rtf1 {unfinished}`, String.raw`{\rtf1 ok}}`, String.raw`{\rtf1 ok}trailing`,
    String.raw`{\rtf1 \'fz}`, String.raw`{\rtf1 \bin100 ab}`, String.raw`{\rtf1 \uc-1}`,
    String.raw`{\rtf1 \u}`, String.raw`{\rtf1 \u99999?}`, '{\\rtf1 ' + '{'.repeat(300) + '}'.repeat(301)]) {
    assert.deepEqual(await read('rtf', rtf), failed)
  }
})

test('portable readers obey the worker deadline and retained text limit', async () => {
  const data = zip({ [main]: document(paragraph('x'.repeat(FILE_TEXT_KEPT + 100))) }, false)
  assert.equal((await read('docx', data)).text.length, FILE_TEXT_KEPT)
  assert.deepEqual(await read('rtf', '{\\rtf1 test}', { ...linux, timeoutMs: 50, reader: new URL('data:text/javascript,for(;;){}') }), failed)
})

test('reader availability follows the base and gives a distinct result for legacy Word and PDF', async () => {
  for (const opts of [linux, { platform: 'darwin', hasTextutil: false, findPdfReader: () => undefined }] as const) {
    assert.deepEqual(await read('docx', docx(paragraph('portable')), opts), ok('portable'))
    assert.deepEqual(await read('rtf', '{\\rtf1 portable}', opts), ok('portable'))
    assert.deepEqual(await read('doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), opts), unavailable)
    assert.deepEqual(await read('pdf', '%PDF-1.4', opts), unavailable)
  }
})
