import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseText, triptychUrl, paragraphs, panelCss, setDetail } from '../src/client/svg.js'

test('raw source is inline', () => {
  assert.equal(parseText('<svg viewBox="0 0 1 1"></svg>').mode, 'inline')
  assert.equal(parseText('  <?xml version="1.0"?><svg/>').mode, 'inline')
})
test('a SRC line names a url and keeps the caption', () => {
  const s = parseText('SRC https://a/b.svg\nThe map of everything.')
  assert.equal(s.mode, 'src'); assert.equal(s.src, 'https://a/b.svg')
  assert.deepEqual(s.caption, ['The map of everything.'])
})
test('relative urls work, and empty or unknown text is refused', () => {
  assert.equal(parseText('SRC /assets/x/y.svg').src, '/assets/x/y.svg')
  assert.equal(parseText('').mode, 'empty')
  assert.equal(parseText('just some words').mode, 'unknown')
})

test('MODE cover is off unless the item asks for it', () => {
  assert.equal(!!parseText('SRC https://x/map.svg\na caption').cover, false)
})
test('MODE cover is on when the item says so, and is not read as a caption', () => {
  const spec = parseText('SRC https://x/map.svg\nMODE cover\na caption')
  assert.equal(spec.cover, true)
  assert.deepEqual(spec.caption, ['a caption'])
})
test('a MODE it does not know leaves the item ordinary', () => {
  assert.equal(!!parseText('SRC https://x/map.svg\nMODE wallpaper').cover, false)
})

test('a triptych is three views on the page\'s own site', () => {
  assert.equal(
    triptychUrl({ fedwikiSite: 'a.earth', fedwikiSlug: 'one', fedwikiTrioB: 'two', fedwikiTrioC: 'three' }, 'h'),
    '//a.earth/view/one/view/two/view/three')
})
test('a triptych falls back to the host when the node names no site', () => {
  assert.equal(triptychUrl({ fedwikiSlug: 'one' }, 'atlas.example'), '//atlas.example/view/one')
})
test('a node with no slug has no triptych', () => {
  assert.equal(triptychUrl({ fedwikiSite: 'a.earth' }, 'h'), null)
})
test('a missing companion is dropped, never written as an empty view', () => {
  assert.equal(triptychUrl({ fedwikiSlug: 'one', fedwikiTrioB: 'two' }, 'h'), '//h/view/one/view/two')
})

test('paragraphs takes markdown text in story order', () => {
  assert.deepEqual(paragraphs({ story: [
    { type: 'markdown', text: 'first' }, { type: 'markdown', text: 'second' }] }), ['first', 'second'])
})
test('paragraphs skips plugin items and empty text', () => {
  assert.deepEqual(paragraphs({ story: [
    { type: 'svg', text: '<svg/>' }, { type: 'markdown', text: '   ' },
    { type: 'markdown', text: 'kept' }] }), ['kept'])
})
test('paragraphs survives a page with no story', () => {
  assert.deepEqual(paragraphs({}), [])
  assert.deepEqual(paragraphs(null), [])
})

test('the panel sits beside the map on a screen and under it in a column', () => {
  assert.match(panelCss(1200), /right:0/)
  assert.match(panelCss(1200), /min\(38%,420px\)/)
  assert.match(panelCss(420), /bottom:0/)
  assert.doesNotMatch(panelCss(420), /min\(38%,420px\)/)
})

test('the small cover drops its page labels and the large one keeps them', () => {
  const mk = () => {
    const g = { style: {} }
    return { querySelector: (sel) => sel === '.gmap-page-labels' ? g : null, _g: g }
  }
  const small = mk(); setDetail(small, 420)
  assert.equal(small._g.style.display, 'none')
  const large = mk(); setDetail(large, 1200)
  assert.equal(large._g.style.display, '')
})
test('a drawing with no page labels is left alone', () => {
  assert.equal(setDetail({ querySelector: () => null }, 420), false)
  assert.equal(setDetail(null, 420), false)
})
