/** Repeated copies should always restore the original label, including after a rejected write. */
export function bindCopy(button, text, failure = '请手动选中复制') {
  const label = button.textContent
  let timer
  button.onclick = async () => {
    clearTimeout(timer)
    button.disabled = true
    try {
      await navigator.clipboard.writeText(text)
      button.textContent = '已复制'
    } catch {
      button.textContent = failure
    } finally {
      button.disabled = false
      timer = setTimeout(() => { button.textContent = label }, 1600)
    }
  }
}
