import { bytes, data, element, githubFallback, link } from './site.js'

const container = document.querySelector('#releases')
function releaseCard(release, channel, isStable) {
  const card = element('article', undefined, 'release-card ' + (isStable ? 'stable' : 'beta'))
  card.append(element('h2', channel))
  card.append(element('p', isStable
    ? '适合日常使用。在启动器里选择正式通道，会收到后续正式版更新。'
    : '体验预发布功能。在启动器里选择测试通道，可以收到更高版本的测试版和正式版。'))
  if (!release) {
    card.append(element('p', '目前没有公开发行。'))
    return card
  }
  card.append(element('p', release.tag, 'release-tag'))
  const installer = release.assets.find((item) => /-Installer-[^/]+\.exe$/i.test(item.name))
  if (installer)
    card.append(
      link(
        '下载安装程序' + (installer.size ? ' · ' + bytes(installer.size) : ''),
        installer.url,
        isStable ? 'btn primary' : 'btn secondary',
      ),
    )
  const links = element('div', undefined, 'release-links')
  const payload = release.assets.find((item) => /-app\.zip$/i.test(item.name))
  if (payload) links.append(link('应用更新包', payload.url))
  links.append(link('GitHub 发行页 ↗', release.url))
  card.append(links)
  return card
}
data('releases')
  .then(({ stable, beta }) => {
    container.replaceChildren(releaseCard(stable, '正式版', true), releaseCard(beta, '测试版', false))
  })
  .catch(() => githubFallback(container, '前往 GitHub 下载公开版本 ↗', '/releases'))
