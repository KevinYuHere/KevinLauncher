try {
  const saved = localStorage.getItem('kl-web-theme')
  if (['blue', 'winter', 'orbit', 'light'].includes(saved)) document.documentElement.dataset.theme = saved
} catch {
  /* Reading remains available when local storage is disabled. */
}
