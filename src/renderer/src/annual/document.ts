import html from './index.html?raw'
import style from './style.css?raw'
import yearbook from './yearbook.css?raw'
import stories from './stories.css?raw'
import quiet from './quiet.css?raw'
import launcher from './launcher.css?raw'
import bridge from './bridge.js?raw'
import poster from './poster.js?raw'
import starlight from './starlight.js?raw'
import edition from './edition.js?raw'
import motion from './motion.js?raw'
import memories from './memories.js?raw'
import chapters from './chapters.js?raw'
import app from './app.js?raw'

// A sandboxed file:// frame cannot fetch siblings. Only ship trusted build inputs
// in its document. User text and images arrive separately on the message port.
export function reportDocument(): string {
  const nonce = crypto.randomUUID().replaceAll('-', '')
  const styles = [style, yearbook, stories, quiet, launcher].join('\n')
  const scripts = [bridge, poster, starlight, edition, motion, memories, chapters, app].join('\n;\n')
  return html.replace('REPORT_NONCE',nonce)
    .replace('<!-- styles -->', () => '<style>'+styles+'</style>')
    .replace('<!-- scripts -->', () => '<script nonce="'+nonce+'">'+scripts+'</script>')
}
