import { element, siteRoot } from './site.js'

function choices(container, entries, action, selected = 0) {
  if (!container) return
  const buttons = entries.map(([key, label], index) => {
    const button = element('button', label)
    button.type = 'button'
    button.dataset.choice = key
    button.addEventListener('click', () => activate(index))
    container.append(button)
    return button
  })
  function activate(index) {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)))
    action(entries[index][0], index)
  }
  activate(selected)
}
const materialNames = [
  ['frost', '毛玻璃'],
  ['mica', '云母'],
  ['liquid', '液态'],
  ['shine', '高光'],
  ['winter', '冰晶'],
  ['orbit', '星轨'],
]
for (const bar of document.querySelectorAll('.materials')) {
  const surface = bar.parentElement.querySelector('.glass-demo')
  choices(bar, materialNames, (key) => {
    surface.dataset.glass = key
  })
}
for (const range of document.querySelectorAll('.blur-range'))
  range.addEventListener('input', () => {
    const card = range.closest('.card')
    card.querySelector('.glass-demo').style.setProperty('--blur', range.value + 'px')
    card.querySelector('[data-blur]').value = range.value + ' px'
  })
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
for (const scene of document.querySelectorAll('[data-parallax]')) {
  const range = scene.parentElement.querySelector('.depth-range')
  function pose(x, y) {
    scene.style.setProperty('--x', String(x))
    scene.style.setProperty('--y', String(y))
  }
  range?.addEventListener('input', () => pose(Number(range.value) / 100, Number(range.value) / 200))
  scene.addEventListener('pointermove', (e) => {
    if (reduced.matches || e.pointerType === 'touch') return
    const box = scene.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * 2 - 1
    pose(x, ((e.clientY - box.top) / box.height) * 2 - 1)
    if (range) range.value = String(Math.round(x * 100))
  })
  scene.addEventListener('pointerleave', () => {
    pose(0, 0)
    if (range) range.value = '0'
  })
}
for (const figure of document.querySelectorAll('.instrument')) {
  const views = [...figure.querySelectorAll('[data-view-choice]')]
  views.forEach((button) =>
    button.addEventListener('click', () => {
      figure.dataset.view = button.dataset.viewChoice
      views.forEach((other) => other.setAttribute('aria-pressed', String(button === other)))
    }),
  )
}
for (const button of document.querySelectorAll('.play-hud')) {
  const demo = button.parentElement.querySelector('.hud-demo')
  const label = demo.querySelector('.hud span')
  let timers = []
  button.addEventListener('click', () => {
    timers.forEach(clearTimeout)
    demo.classList.remove('is-playing')
    void demo.offsetWidth
    demo.classList.add('is-playing')
    label.textContent = '正在启动'
    timers = [
      setTimeout(
        () => {
          label.textContent = '示例 · 120 FPS / GPU 64%'
        },
        reduced.matches ? 0 : 560,
      ),
      setTimeout(() => {
        label.textContent = '就绪'
        demo.classList.remove('is-playing')
      }, 5000),
    ]
  })
}
for (const files of document.querySelectorAll('.file-pills')) {
  const methods = [
    ['.exe', '直接启动 Windows 程序。'],
    ['.bat', '运行批处理脚本。'],
    ['.cmd', '运行命令脚本。'],
    ['.ps1', '通过 PowerShell 启动脚本。'],
    ['.lnk', '按快捷方式保存的目标启动。'],
  ]
  choices(
    files,
    methods.map(([key]) => [key, key]),
    (_, i) => {
      files.parentElement.querySelector('.method-copy').textContent = methods[i][1]
    },
  )
}
const games = [
  [
    'genshin',
    '原神',
    '从游戏缓存同步祈愿记录，按卡池查看统计。预下载的资源可在正式更新时复用。',
    ['游戏更新与预下载', '祈愿记录', '截图图库', '使用时长'],
  ],
  [
    'rail',
    '崩坏：星穹铁道',
    '同步跃迁记录，分别查看各卡池的历史。可以预下载游戏资源，并在正式更新时复用。',
    ['游戏更新与预下载', '跃迁记录', '截图图库', '使用时长'],
  ],
  [
    'zzz',
    '绝区零',
    '从游戏缓存读取调频记录，在独立卡池中查看历史和统计。支持游戏资源预下载。',
    ['游戏更新与预下载', '调频记录', '截图图库', '使用时长'],
  ],
  [
    'ark',
    '明日方舟',
    '通过账号授权同步寻访记录。游戏更新按明日方舟自己的增量资源流程处理。',
    ['游戏增量更新', '寻访记录', '截图图库', '使用时长'],
  ],
  [
    'endfield',
    '明日方舟：终末地',
    '通过官方启动器进入游戏，按真实游戏进程计时。支持官服与 B 服资源更新，角色寻访与武库申领分开统计。',
    ['更新与预下载', '寻访与武库记录', '截图图库', '使用时长'],
  ],
  [
    'planet',
    '星布谷地',
    '识别国服游戏和相册。历史记录可手动填写，也可从自己的历史页图片提取文字后逐项核对。',
    ['国服资源', '手动与图片录入', '相册', '使用时长'],
  ],
  [
    'nte',
    '异环',
    '支持国服官方通道更新。选择游戏内历史页截图，在本机识别、核对后保存记录，也可导入支持的 JSON。',
    ['国服游戏更新', '截图识别与记录导入', '截图图库', '使用时长'],
  ],
  [
    'idv',
    '第五人格',
    '通过第三方 idv-login 打开登录界面，更新仅覆盖该工具。选择实际游戏目录后可按游戏进程计时。此模块没有抽卡记录。',
    ['idv-login 启动', '工具更新', '游戏进程计时'],
  ],
  [
    'custom',
    '自定义应用',
    '添加 Windows 程序、脚本、快捷方式或其他启动器。每个应用可以保存多套启动方式，也可以关联其他应用一起启动。',
    ['多种启动方式', '关联启动', '独立外观'],
  ],
]
const picker = document.querySelector('.game-choices')
if (picker)
  choices(
    picker,
    games.map(([id, n]) => [id, n]),
    (_, index) => {
      const [, name, desc, tags] = games[index]
      document.getElementById('game-name').textContent = name
      document.getElementById('game-copy').textContent = desc
      document.getElementById('game-tags').replaceChildren(...tags.map((t) => element('span', t)))
    },
  )
const gallery = document.querySelector('.theme-gallery')
if (gallery) {
  const themes = [
    ['winter', '凛冬霜冕', '冰蓝折射、细雪与霜纹。'],
    ['orbit', '星轨手记', '紫色星轨与金色细线，照亮面板的轮廓。'],
    ['storm', '霆骇列律', '金色电光沿棱线划过，配合利落的切换动画。'],
  ]
  choices(
    gallery.querySelector('.gallery-select'),
    themes.map(([id, n]) => [id, n]),
    (key, i) => {
      gallery.dataset.skin = key
      gallery.querySelector('#skin-title').textContent = themes[i][1]
      gallery.querySelector('#skin-desc').textContent = themes[i][2]
      const download = gallery.querySelector('#skin-link')
      download.hidden = key !== 'winter'
      if (key === 'winter') download.href = new URL('assets/downloads/official.frostcrown.kltheme', siteRoot)
    },
  )
  const observer = new IntersectionObserver((entries) =>
    gallery.classList.toggle('visible', entries[0].isIntersecting),
  )
  observer.observe(gallery)
}
