import test from 'node:test'
import assert from 'node:assert/strict'
import { backdropStyle, backdropVideo, destination, render, setSiteHosts } from '../src/render.js'

test('backgrounds accept local images and support transparent tiles', () => {
  const backgroundImage = '/uploads/0123456789abcdef01234567.webp'
  const css = backdropStyle({ backgroundImage, backgroundFit: 'tile', backgroundOpacity: 35 })
  assert.equal(css['background-image'], 'url(' + backgroundImage + ')')
  assert.equal(css['background-repeat'], 'repeat')
  assert.equal(css.opacity, 0.35)
  assert.equal(backdropStyle({ backgroundImage: 'https://example.org/a.jpg' })['background-image'], 'none')
  assert.equal(backdropStyle({})['background-image'], 'none')
})

test('layer shadows work independently of text effects and accept sharp edges', () => {
  const layer = { type: 'image', src: '/uploads/0123456789abcdef01234567.png', dropX: -3, dropBlur: 0, dropOpacity: 100 }
  assert.doesNotMatch(render(layer, 0), /drop-shadow/)
  layer.dropShadow = true
  assert.match(render(layer, 0), /filter:drop-shadow\(-3px 4px 0px #000000ff\)/)
  const text = render({ ...layer, type: 'text', text: 'Test', textEffects: { width: 2, stroke: '#ffffff' } }, 0)
  assert.match(text, /paint-order:stroke fill/)
  assert.match(text, /filter:drop-shadow/)
})

test('background video uses local clips and shares image positioning', () => {
  for (const ext of ['mp4', 'webm']) {
    const page = {
      backgroundImage: '/uploads/0123456789abcdef01234567.' + ext,
      backgroundFit: 'stretch',
      backgroundPosition: 'top right',
    }
    assert.equal(backdropVideo(page), page.backgroundImage)
    const css = backdropStyle(page)
    assert.equal(css['object-position'], 'top right')
    assert.equal(css['object-fit'], 'fill')
    assert.equal(css['background-image'], 'none')
  }
  const gif = { backgroundImage: '/uploads/0123456789abcdef01234567.gif' }
  assert.equal(backdropVideo(gif), null)
  assert.equal(backdropStyle(gif)['background-image'], 'url(' + gif.backgroundImage + ')')
  assert.equal(backdropVideo({ backgroundImage: 'https://example.org/a.webm' }), null)
})

test('snapped videos fit within both layout bounds and preserve the original fit on unlock', () => {
  const clip = { type: 'video', src: '/clip.webm', w: 60, h: 45, mobile: { w: 90, h: 30 }, fit: 'cover', ratio: 2 }
  const html = render(clip, 0, false, 0)
  assert.match(html, /width:min\(60cqw,90cqh\);height:min\(45cqh,30cqw\)/)
  assert.match(html, /width:min\(90cqw,60cqh\);height:min\(30cqh,45cqw\)/)
  assert.match(html, /--stack-ratio:2;/)
  assert.match(html, /video ratioLocked/)
  delete clip.ratio
  assert.match(render(clip, 0), /object-fit:cover/)
})

test('destination normalizes configured site hosts to relative links', () => {
  setSiteHosts(['myweirdsite.net', 'www.myweirdsite.net'])
  assert.equal(destination('https://myweirdsite.net/shrines/tea?a=1#top'), '/shrines/tea?a=1#top')
  assert.equal(destination('https://www.myweirdsite.net/about'), '/about')
  assert.equal(destination('https://example.org/other'), 'https://example.org/other')
  setSiteHosts([])
  assert.equal(destination('https://myweirdsite.net/about'), 'https://myweirdsite.net/about')
})
