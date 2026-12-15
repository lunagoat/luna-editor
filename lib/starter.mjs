// What a brand-new site starts as: one blank white home page.
export function createStarterSite(siteName = 'My Weird Site') {
  const title = String(siteName || 'My Weird Site').trim() || 'My Weird Site'
  return {
    title,
    autoMobile: true,
    background: '#ffffff',
    screens: 1,
    items: [],
    pages: [],
  }
}
