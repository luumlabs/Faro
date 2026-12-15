import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { isLocalSwiftUrl } from '../src/tools/swift-local.ts'

const base = 'https://docs.swift.org/6.4/documentation/the-swift-programming-language'

test('auditable UTF-8 snapshot only contains pinned public section metadata and bounded prose', async () => {
  const bytes = await readFile(new URL('../src/tools/data/swift-book-6.4.json', import.meta.url))
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '8c19228176452c2d9f0fa97160440fd892732befae4d07470cc5062fafc29d26',
  )
  const book = JSON.parse(bytes.toString())
  assert.equal(book.revision, '0e8aa8c0fb7651714aaafa2c63a974d25244133e')
  assert.equal(book.base, base)
  assert.deepEqual(Object.keys(book).sort(), ['base', 'chapters', 'edition', 'revision'])
  assert.equal(book.chapters.length, 9)
  const urls = new Set<string>()
  for (const chapter of book.chapters) {
    assert.deepEqual(Object.keys(chapter).sort(), ['sections', 'slug', 'title'])
    for (const section of chapter.sections) {
      assert.deepEqual(Object.keys(section).sort(), ['anchor', 'heading', 'text'])
      const url = base + '/' + chapter.slug + '#' + section.anchor
      assert.ok(isLocalSwiftUrl(url) && !urls.has(url))
      urls.add(url)
      assert.ok(section.text.length >= 100 && section.text.length <= 2300)
      assert.doesNotMatch(
        section.text,
        /https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\/(?:Users|home)\/|-----BEGIN |Authorization:\s|\b\d[\d ()-]{7,}\d\b/i,
      )
    }
  }
  assert.equal(urls.size, 107)
})
