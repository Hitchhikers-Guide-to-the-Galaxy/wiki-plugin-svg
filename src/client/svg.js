import { openFullscreen } from '@fortyfoxes/wiki-capsule'

// Dangerous element tags — stripped entirely from SVG capsules.
// foreignObject is NOT in this list — Mermaid 11 uses it for labels.
// Its HTML content is sanitised separately in sanitizeElement.
const STRIP_TAGS = new Set([
  'script', 'iframe', 'object', 'embed', 'form',
  'input', 'button', 'select', 'textarea', 'meta', 'link',
])

// Attribute names that are unsafe (inline event handlers + JS hrefs)
export const isDangerousAttr = (name, value) => {
  if (/^on[a-z]/i.test(name)) return true
  if ((name === 'href' || name === 'xlink:href') && /^\s*javascript:/i.test(value)) return true
  return false
}

// Attribute names that allow external URLs — blocked on <use> and <image>
const REMOTE_HREF_TAGS = new Set(['use', 'image', 'feimage'])

export const isRemoteHref = (tagName, attrName, value) => {
  if (attrName !== 'href' && attrName !== 'xlink:href') return false
  if (!REMOTE_HREF_TAGS.has(tagName.toLowerCase())) return false
  return /^https?:\/\//i.test(value) || value.startsWith('//')
}

// Strip dangerous HTML from inside a foreignObject (Mermaid label divs etc.)
const sanitizeForeignObject = (fo) => {
  const toRemove = []
  const walkHTML = (node) => {
    if (node.nodeType !== 1) return
    if (node.tagName.toLowerCase() === 'script') { toRemove.push(node); return }
    for (const attr of Array.from(node.attributes)) {
      if (/^on[a-z]/i.test(attr.name)) node.removeAttribute(attr.name)
    }
    Array.from(node.children).forEach(walkHTML)
  }
  walkHTML(fo)
  toRemove.forEach(n => n.parentNode?.removeChild(n))
}

// Walk an SVG DOM element, remove dangerous nodes and attributes in place.
// Returns the mutated element (same reference).
export const sanitizeElement = (el) => {
  const toRemove = []
  const walk = (node) => {
    if (node.nodeType !== 1) return // element nodes only
    const tag = node.tagName.toLowerCase().split(':').pop()
    if (STRIP_TAGS.has(tag)) { toRemove.push(node); return }
    // Sanitise foreignObject HTML rather than stripping it (Mermaid 11 uses it for labels)
    if (tag === 'foreignobject') { sanitizeForeignObject(node); return }

    const attrs = Array.from(node.attributes)
    for (const attr of attrs) {
      if (isDangerousAttr(attr.name, attr.value)) node.removeAttribute(attr.name)
      else if (isRemoteHref(node.tagName, attr.name, attr.value)) node.removeAttribute(attr.name)
    }
    Array.from(node.children).forEach(walk)
  }
  walk(el)
  toRemove.forEach(n => n.parentNode && n.parentNode.removeChild(n))
  return el
}

// Parse SVG text in the browser and return a sanitised clone, or null on error.
const parseSVG = (text) => {
  const parser = new DOMParser()
  const doc = parser.parseFromString(text.trim(), 'image/svg+xml')
  if (doc.querySelector('parsererror')) return null
  const svg = doc.documentElement
  if (svg.tagName.toLowerCase() !== 'svg') return null
  sanitizeElement(svg)
  return svg
}

// Fullscreen comes from the shared capsule. This file used to carry its own
// byte-identical copy, which is why the backdrop had to be fixed in two places
// and was fixed in one. A capsule carries its own background, so the default
// PAPER card reads as a mount around it.

// The resolution context of the page holding the SVG: the lineup page's own
// getContext() (view + the sites in its journal), else the title of a core
// internal link on the same page. Leaves the context alone if neither exists.
export const setContext = (wiki, $page) => {
  if (!wiki || !wiki.pageHandler || !$page) return
  const el = $page.jquery ? $page[0] : $page
  if (!el) return
  let ctx = null
  try {
    const key = el.dataset && el.dataset.key
    const pageObject = key && wiki.lineup && wiki.lineup.atKey && wiki.lineup.atKey(key)
    if (pageObject && pageObject.getContext) ctx = pageObject.getContext()
  } catch (err) { ctx = null }
  if (!ctx) {
    const link = el.querySelector && el.querySelector('a.internal[title]')
    if (link) ctx = link.getAttribute('title').split(' => ')
  }
  if (Array.isArray(ctx) && ctx.length) wiki.pageHandler.context = ctx
}

// Dispatch a data-fedwiki-action from a clicked element.
const dispatchAction = (actionEl, e, $page) => {
  const action = actionEl.dataset.fedwikiAction
  const page = actionEl.dataset.fedwikiPage
  const site = actionEl.dataset.fedwikiSite || undefined
  if (action !== 'open-page' || !page) return false
  e.stopPropagation()
  if (window.wiki && window.wiki.doInternalLink) {
    // A core [[link]] click sets pageHandler.context from the link's title
    // ("view => site => site", the page's fork sites) before navigating. Do the
    // same, or a page that lives only on a neighbour site opens as a ghost.
    setContext(window.wiki, $page)
    // doInternalLink(title, $page, site): open relative to this page
    // (shift-click → new column), resolving the slug locally instead of ghosting.
    window.wiki.doInternalLink(page, e.shiftKey ? null : $page, site || null)
  } else {
    const slug = page.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')
    const href = site ? `http://${site}/${slug}.html` : `/${slug}.html`
    window.open(href, '_blank')
  }
  return true
}

// Item text is either raw SVG source (anything starting with "<") or a small
// DSL whose only command today is SRC, naming a URL to fetch. The fetched text
// goes through the same parser and sanitiser, so a remote map is the same DOM
// as a pasted one — clicks, fullscreen and open-page all behave identically.
export const parseText = (text) => {
  const t = (text || '').trim()
  if (!t) return { mode: 'empty' }
  if (t.startsWith('<')) return { mode: 'inline', source: t }
  const spec = { mode: 'src', src: '', caption: [] }
  for (const raw of t.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^([A-Z]+):?\s+(.*)$/)
    if (m && m[1] === 'SRC') spec.src = m[2].trim()
    else if (m && m[1] === 'MODE') spec.cover = m[2].trim().toLowerCase() === 'cover'
    else spec.caption.push(line)
  }
  return spec.src ? spec : { mode: 'unknown' }
}

// Prepare a parsed SVG for the column and put it in the capsule.
const place = (capsule, source) => {
  const svg = parseSVG(source)
  if (!svg) return false
  // Read the drawn size before overwriting width, so a missing viewBox is built from it.
  if (!svg.hasAttribute('viewBox') && svg.hasAttribute('height')) {
    const w = parseFloat(svg.getAttribute('width')) || 400
    const h = parseFloat(svg.getAttribute('height')) || 300
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  }
  svg.setAttribute('width', '100%')
  // A fixed height would keep the box tall while the drawing shrinks to the column
  // width, leaving white bands above and below. Let the viewBox set the height.
  if (svg.hasAttribute('viewBox')) svg.removeAttribute('height')
  svg.style.height = 'auto'
  svg.style.display = 'block'
  capsule.textContent = ''
  capsule.appendChild(svg)
  return true
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

const note = (el, text, colour) => {
  el.innerHTML = `<p style="padding:8px;color:${colour};font-style:italic;margin:0;">${esc(text)}</p>`
}

// An item that cannot render must still say which plugin it is, what it was
// given, and how to open it. An uneditable error is an item nobody can fix.
const problem = (div, message, text) => {
  const raw = (text || '').trim()
  const head = raw.split('\n')[0].slice(0, 90)
  div.html(`<div class="svg-error" style="padding:8px;color:#c00;">
  <b>svg plugin</b> — ${esc(message)}
  ${head ? `<div style="color:#666;font-family:ui-monospace,Menlo,monospace;font-size:11px;margin-top:4px;word-break:break-all;">${esc(head)}${raw.length > head.length ? ' …' : ''}</div>` : '<div style="color:#666;font-size:11px;margin-top:4px;">the item is empty</div>'}
  <div style="color:#999;font-size:11px;margin-top:6px;">double-click to edit · expects SVG source, or <code>SRC</code> followed by a URL</div>
</div>`)
}

export const emit = (div, item) => {
  const spec = parseText(item.text)
  if (spec.mode === 'empty') {
    problem(div, 'nothing to draw', '')
    return
  }
  if (spec.mode === 'unknown') {
    problem(div, 'the text is neither SVG source nor a SRC line', item.text)
    return
  }

  // The capsule exists before any fetch returns, so bind() always finds it and
  // its delegated handlers cover whatever is placed inside later.
  const capsule = document.createElement('div')
  capsule.className = 'svg-capsule'
  capsule.style.cssText = 'width:100%;overflow:hidden;cursor:zoom-in;'
  div[0].appendChild(capsule)

  if (spec.mode === 'inline') {
    if (!place(capsule, spec.source)) problem(div, 'the source did not parse as SVG', item.text)
    return
  }

  // The caption is drawn straight away and independently of the fetch, so it
  // reads while the map is loading and survives a fetch that fails. It goes
  // through the wiki's own resolver, so [[internal]] and [url label] links work
  // here exactly as they do in a markdown item.
  let caption = null
  if (spec.caption.length) {
    const text = spec.caption.join(' ')
    const cap = document.createElement('p')
    caption = cap
    cap.className = 'svg-caption'
    cap.style.cssText = 'font-style:italic;color:#666;margin:6px 0 0;'
    cap.innerHTML = window.wiki && window.wiki.resolveLinks ? window.wiki.resolveLinks(text) : esc(text)
    div[0].appendChild(cap)
  }

  note(capsule, `loading ${spec.src}`, '#999')
  fetch(spec.src, { mode: 'cors' })
    .then(r => {
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`)
      return r.text()
    })
    .then(text => {
      if (!place(capsule, text)) throw new Error('the file did not parse as SVG')
    })
    .catch(err => {
      // A front cover is furniture on a Welcome Visitors page. A wiki that has
      // no map yet should read as its words, not as a red error in a
      // stranger's face — so the cover takes itself down and says so only in
      // the console, where its author is.
      if (spec.cover) {
        // the caption goes too: "click any page to float it over the map" is
        // nonsense with no map above it, and a dangling line is its own kind
        // of error message
        capsule.remove()
        if (caption) caption.remove()
        console.warn(`svg cover: no map at ${spec.src} — ${err.message}`)
        return
      }
      note(capsule, `could not load ${spec.src} — ${err.message}`, '#c00')
    })
}

// ------------------------------------------------------------------- cover
// A front cover obeys one rule and no other: a click floats the page over the
// map, or it opens a triptych. Nothing navigates away by accident. Everything
// below is inert unless the item says MODE cover, so every svg item already
// on the farm behaves exactly as it did.

const pageUrl = (site, slug, ext) => {
  const here = typeof window !== 'undefined' ? window.location.host : ''
  return (!site || site === here) ? `/${slug}.${ext}` : `//${site}/${slug}.${ext}`
}

// The lineup URL for three pages, read off the node the map drew: the page
// itself and the two companions wiki-gmap-pages chose for it.
export const triptychUrl = (data, host) => {
  const site = data.fedwikiSite || host
  const parts = [data.fedwikiSlug, data.fedwikiTrioB, data.fedwikiTrioC].filter(Boolean)
  if (!parts.length) return null
  return `//${site}/` + parts.map(s => `view/${s}`).join('/')
}

// The first paragraph is what a glance costs. The whole page is a second
// decision, which is why it is a button and not the default.
export const paragraphs = (page) => {
  const out = []
  for (const it of (page && page.story) || []) {
    if (!it || (it.type && it.type !== 'markdown' && it.type !== 'paragraph')) continue
    const t = typeof it.text === 'string' ? it.text.trim() : ''
    if (t) out.push(t)
  }
  return out
}

const linkify = (text) => (window.wiki && window.wiki.resolveLinks)
  ? window.wiki.resolveLinks(text) : esc(text)

const PANEL_BASE = 'position:absolute;overflow:auto;background:rgba(255,255,255,0.96);' +
  'backdrop-filter:blur(2px);padding:14px 16px 16px;font-size:13px;line-height:1.45;' +
  'color:#2f4356;z-index:5;'

// A panel to one side is right on a screen and wrong in a wiki column: at 420px
// a third of the width is not a panel, it is a wall in front of the map. Below
// that the page docks to the bottom instead, so the map stays the thing you
// are looking at either way.
export const panelCss = (width) => PANEL_BASE + (width >= 560
  ? 'top:0;right:0;width:min(38%,420px);max-height:100%;border-left:1px solid #c6d3dc;' +
    'box-shadow:-6px 0 24px rgba(60,86,105,0.18);'
  : 'left:0;right:0;bottom:0;max-height:58%;border-top:1px solid #c6d3dc;' +
    'box-shadow:0 -6px 24px rgba(60,86,105,0.18);')

const closeOverlay = (host) => {
  const old = host.querySelector('.svg-cover-overlay')
  if (old) old.remove()
}

// The item is the panel's host when the cover is embedded; the fullscreen
// cover passes its own overlay instead. Nothing here knows which it is.
const overlayHost = (div) => {
  const el = div[0]
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
  return el
}

// Level of detail, and the only one a flat map needs: at a wiki column's width
// a page label is a smudge, so the small cover keeps the region names and
// drops the page names. It is the same asset either way — nothing is redrawn,
// only a threshold changes, which is what [[Level of Detail]] argues for.
export const detailWidth = 560

export const setDetail = (root, width) => {
  const g = root && root.querySelector('.gmap-page-labels')
  if (!g) return false
  g.style.display = width < detailWidth ? 'none' : ''
  return true
}

const openOverlay = (host, data, lookupRoot) => {
  closeOverlay(host)
  const site = data.fedwikiSite || window.location.host
  const slug = data.fedwikiSlug || ''
  const title = data.fedwikiPage || slug
  const trip = triptychUrl(data, window.location.host)
  const root = lookupRoot || host

  const panel = document.createElement('div')
  panel.className = 'svg-cover-overlay'
  panel.style.cssText = panelCss(host.getBoundingClientRect().width || 0)
  panel.innerHTML = `
    <div style="display:flex;align-items:baseline;gap:8px;margin-bottom:2px;">
      <b style="font-size:15px;flex:1;">${esc(title)}</b>
      <button class="svg-cover-close" title="back to the map"
        style="border:0;background:none;font-size:18px;line-height:1;cursor:pointer;color:#7b8ea0;">×</button>
    </div>
    <div style="color:#8296a6;font-size:11px;margin-bottom:8px;">${esc(site)}</div>
    <div class="svg-cover-body" style="color:#7b8ea0;font-style:italic;">reading…</div>
    <div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;">
      <button class="svg-cover-more" style="border:1px solid #c6d3dc;background:#f7f9fb;border-radius:3px;
        padding:3px 9px;font-size:12px;cursor:pointer;color:#41586a;">read the page</button>
      ${trip ? `<a class="svg-cover-trip" href="${esc(trip)}" target="_blank" rel="noopener"
        style="border:1px solid #d8c0a8;background:#fdf6ef;border-radius:3px;padding:3px 9px;
        font-size:12px;color:#7a4a2a;text-decoration:none;">triptych ↗</a>` : ''}
    </div>`
  host.appendChild(panel)

  const body = panel.querySelector('.svg-cover-body')
  const more = panel.querySelector('.svg-cover-more')
  panel.querySelector('.svg-cover-close').addEventListener('click', () => closeOverlay(host))

  let all = null
  fetch(pageUrl(site, slug, 'json'), { mode: 'cors' })
    .then(r => { if (!r.ok) throw new Error(`${r.status}`); return r.json() })
    .then(page => {
      all = paragraphs(page)
      if (!all.length) throw new Error('no text')
      body.style.cssText = ''
      body.innerHTML = linkify(all[0])
      if (all.length < 2) more.remove()
    })
    .catch(() => {
      body.innerHTML = `<a href="${esc(pageUrl(site, slug, 'html'))}" target="_blank" rel="noopener">open ${esc(title)}</a>`
      body.style.cssText = ''
      more.remove()
    })

  if (more) more.addEventListener('click', () => {
    if (!all) return
    body.innerHTML = all.map(t => `<div style="margin-bottom:8px;">${linkify(t)}</div>`).join('')
    more.remove()
  })

  // D2's second branch: a link inside the panel opens a triptych, never a
  // quiet navigation that loses the map.
  panel.addEventListener('click', (e) => {
    const a = e.target.closest('a.internal, a[data-page-name]')
    if (!a) return
    // preventDefault alone is not enough: the wiki's own delegated handler is
    // listening further up and will open the page in the lineup as well, which
    // is exactly the quiet navigation the cover exists to prevent.
    e.preventDefault()
    e.stopPropagation()
    e.stopImmediatePropagation()
    const name = a.dataset.pageName || a.getAttribute('href') || ''
    const want = name.replace(/^\//, '').replace(/\.html$/, '')
    const node = root.querySelector(`[data-fedwiki-slug="${CSS.escape(want)}"]`)
    const url = node ? triptychUrl(node.dataset, window.location.host)
                     : `//${site}/view/${want}`
    window.open(url, '_blank', 'noopener')
  })
  return panel
}

// The shared capsule fullscreen clones the SVG into an overlay of its own, so
// the clone carries none of the cover's handlers and the panel would open
// behind it. A cover that fills the screen has to be a cover, not a picture of
// one, so it gets its own — and the wiki stays visible through the scrim and
// one Escape away, which is the whole of "reachable behind it at all times".
const openCover = (svgEl, div) => {
  const overlay = document.createElement('div')
  overlay.className = 'svg-cover-full'
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:10000;' +
    'background:rgba(238,243,247,0.94);cursor:zoom-out;overflow:hidden;'

  const clone = svgEl.cloneNode(true)
  clone.style.display = 'block'
  clone.style.width = '100%'
  clone.style.height = '100%'
  clone.style.cursor = 'default'
  clone.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  overlay.appendChild(clone)

  const hint = document.createElement('div')
  hint.style.cssText = 'position:absolute;top:10px;right:14px;font:12px/1.4 -apple-system,' +
    'Helvetica,Arial,sans-serif;color:#7b8ea0;cursor:pointer;z-index:2;'
  hint.textContent = 'esc — back to the wiki'
  overlay.appendChild(hint)

  document.body.appendChild(overlay)
  // Full screen IS the large treatment — no need to measure a viewport to
  // learn that, and measuring it is how the labels vanished when innerWidth
  // came back 0 in a browser that was not compositing.
  setDetail(clone, Infinity)

  const close = () => {
    overlay.remove()
    document.removeEventListener('keydown', onKey)
  }
  const onKey = (e) => {
    if (e.key !== 'Escape') return
    // Escape closes the panel first and the cover second: the map is the
    // place, and one keystroke should not throw away both.
    if (overlay.querySelector('.svg-cover-overlay')) closeOverlay(overlay)
    else close()
  }
  document.addEventListener('keydown', onKey)
  hint.addEventListener('click', close)

  overlay.addEventListener('click', (e) => {
    if (e.target.closest('.svg-cover-overlay')) return
    const actionEl = e.target.closest('[data-fedwiki-action]')
    if (actionEl) {
      e.stopPropagation()
      if (e.shiftKey) {
        const url = triptychUrl(actionEl.dataset, window.location.host)
        if (url) window.open(url, '_blank', 'noopener')
      } else {
        openOverlay(overlay, actionEl.dataset, clone)
      }
      return
    }
    if (overlay.querySelector('.svg-cover-overlay')) closeOverlay(overlay)
    else close()
  })
  return overlay
}

export const bind = (div, item) => {
  // The editor is wired first and unconditionally. When emit rendered an error
  // there is no capsule, and returning early here used to leave the item with
  // no double-click handler at all: unreadable and unfixable.
  let clickTimer = null
  div.on('dblclick', (e) => {
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null }
    e.preventDefault()
    if (window.wiki && window.wiki.textEditor) window.wiki.textEditor(div, item)
  })

  const capsule = div.find('.svg-capsule')[0]
  if (!capsule) return
  const cover = !!parseText(item.text).cover
  if (cover) {
    div[0].dataset.svgCover = '1'
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.querySelector('.svg-cover-full')) {
        closeOverlay(overlayHost(div))
      }
    })
    // the embedded cover is small, so it sheds its page labels; a resize or a
    // wider column brings them back without redrawing anything
    const detail = () => setDetail(capsule, capsule.getBoundingClientRect().width || 0)
    detail()
    new MutationObserver(detail).observe(capsule, { childList: true })
    window.addEventListener('resize', detail)
  }

  // Single click = navigate (data-fedwiki-action) or fullscreen; double click = edit.
  // Delay fullscreen briefly so a double-click can cancel it and open the editor.
  capsule.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-fedwiki-action]')
    if (actionEl && cover) {
      // the cover's whole rule: float the page, or open the triptych
      e.stopPropagation()
      if (e.shiftKey) {
        const url = triptychUrl(actionEl.dataset, window.location.host)
        if (url) window.open(url, '_blank', 'noopener')
      } else {
        openOverlay(overlayHost(div), actionEl.dataset, div[0])
      }
      return
    }
    if (actionEl && dispatchAction(actionEl, e, div.closest('.page'))) return
    if (clickTimer) clearTimeout(clickTimer)
    clickTimer = setTimeout(() => {
      clickTimer = null
      const svgEl = capsule.querySelector('svg')
      if (svgEl) cover ? openCover(svgEl, div) : openFullscreen(svgEl)
    }, 250)
  })
}

if (typeof window !== 'undefined') {
  window.plugins = window.plugins || {}
  window.plugins['svg'] = { emit, bind }
}
