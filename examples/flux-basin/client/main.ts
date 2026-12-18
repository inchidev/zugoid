import { connect, unot, TR } from '../../sdk/client.ts'
import { controls, InputSender } from '../../sdk/input.ts'
import { InputClock, LocalMotion, RemoteMotion } from '../../sdk/motion.ts'
import { speed, bound, step, limit, velocity, type State } from '../shared.ts'

async function play() {
  const screen = document.querySelector('canvas')!
  const g = screen.getContext('2d')!
  const room = await connect()
  const pad = controls({ area: screen, move: true })
  const clock = new InputClock(step), local = new LocalMotion(), remote = new RemoteMotion()
  let state: State, elapsed = 0, last = 0, received = 0, inputTime: number | undefined
  const colors = ['#53f5fc', '#ff6697']
  pad.enabled = true
  new InputSender(pad, controls => controls.move, move => {
    room.send('drive', { ...move, seq: clock.next(performance.now()) })
  })
  room.onStatus(status => {
    pad.enabled = status === 'live'
    if (!pad.enabled) { clock.reset(); local.reset(); remote.reset() }
  })
  function accept(key: string, data: State) {
    received = performance.now()
    state = data
    const me = data.pilots.find(p => p.id === room.me)
    if (me) inputTime = clock.acknowledge(me.ack, data.t)
    remote.accept([{ id: 'ball', point: data.core }, ...data.pilots.map(point => ({ id: point.id, point }))])
  }
  room.world.on('rink', { add: accept, change: accept })
  // Pinhole camera pitched down over a tiled rink. Z is height above the playing surface.
  let unit = 1, w = 1, h = 1
  type V = [number, number, number]
  const project = (x: number, y: number, z: number) => {
    const k = unit * 24 / (24 - .6 * y - .8 * z)
    return { x: w / 2 + k * x, y: h * .46 + k * (.8 * y - .6 * z), k }
  }
  function path(points: V[], color: string, width = 0) {
    g.beginPath()
    for (const point of points) {
      const p = project(...point)
      g.lineTo(p.x, p.y)
    }
    if (width) { g.lineWidth = width * unit; g.strokeStyle = color; g.stroke() }
    else { g.fillStyle = color; g.fill() }
  }
  function ring(x: number, y: number, z: number, radius: number, color: string, line = 0) {
    path(Array.from({ length: 41 }, (_, i) => [x + radius * Math.cos(i * Math.PI / 20), y + radius * Math.sin(i * Math.PI / 20), z]), color, line)
  }
  function rail(a: number, b: number, c: number, d: number, height: number, color: string) {
    path([[a,b,0],[a,b,height],[c,d,height],[c,d,0]], '#324878')
    path([[a,b,height],[c,d,height]], color, .09)
  }
  function label(text: string, x: number, y: number, size: number, color = '#f8fcff') {
    g.font = '800 ' + size + 'px system-ui'
    g.textAlign = 'center'
    g.fillStyle = color
    g.fillText(text, x, y)
  }
  function draw(time: number) {
    requestAnimationFrame(draw)
    if (!state) return
    const dt = Math.min(.05, (time - last) / 1000), age = (time - received) / 1000
    last = time
    elapsed += dt
    const ratio = Math.min(2, devicePixelRatio)
    w = innerWidth
    h = innerHeight
    if (screen.width !== Math.round(w * ratio) || screen.height !== Math.round(h * ratio)) {
      screen.width = Math.round(w * ratio)
      screen.height = Math.round(h * ratio)
    }
    g.setTransform(ratio, 0, 0, ratio, 0, 0)
    unit = Math.min(w / 13.1, h / 17.5)
    const sky = g.createLinearGradient(0, 0, 0, h)
    sky.addColorStop(0, '#120e35')
    sky.addColorStop(.45, '#413062')
    sky.addColorStop(1, '#060b20')
    g.fillStyle = sky
    g.fillRect(0, 0, w, h)
    for (let i = 1; i < 160; i++) {
      g.fillStyle = i % 6 ? '#ac97ff77' : '#c6feff'
      g.fillRect((Math.sin(i * 72) + 1) * w / 2, (h + Math.cos(i * 133) * h / 2 + elapsed * 3) % h, 1.5, 1.5)
    }
    for (let x = -5; x < 5; x++) for (let y = -7; y < 7; y++) {
      path([[x,y,0],[x+1,y,0],[x+1,y+1,0],[x,y+1,0]], (x+y)%2 ? '#152746' : '#1a2e51')
    }
    path([[-5,0,0],[5,0,0]], '#748ed2', .04)
    ring(0, 0, 0, 1.6, '#869ce1', .055)
    for (const side of [0,1]) {
      const y = side ? -7 : 7, color = colors[side]
      ring(0, y * .68, 0, 1.5, color + '21')
      for (const sign of [-1,1]) {
        rail(sign * 5, 0, sign * 5, y, .5, color)
        rail(sign * 5, y, sign * 2, y, .5, color)
        rail(sign * 2, y, sign * 2, y * 1.09, 1.5, color)
      }
      path([[-2,y,0],[-2,y,1.5],[2,y,1.5],[2,y,0]], color, .11)
      path([[-2,y,0],[2,y,0]], color, .08)
    }
    const self = state.pilots.find(p => p.id === room.me)
    const objects = state.pilots.map(p => ({
      ...p, ...(p.id === room.me ? local.sample(time / 1000, p, { dt, age, speed, inputTime, velocity: () => velocity(pad.move), constrain: bound })
        : remote.sample(p.id, p, age, step)),
    }))
    objects.push({ ...remote.sample('ball', state.core, age, step), id: 'ball', side: -1, ack: -1 })
    for (const { x, y, side, id } of objects.sort((a, b) => a.y - b.y)) {
      ring(x, y, 0, side < 0 ? .48 : .8, '#04091f99')
      if (side < 0) {
        const center = project(x, y, state.core.z), r = center.k * .43
        const ball = g.createRadialGradient(center.x-r*.38, center.y-r*.45, .3, center.x, center.y, r)
        ball.addColorStop(0, '#ffffff')
        ball.addColorStop(.5, '#ffe977')
        ball.addColorStop(1, '#ff7e27')
        g.fillStyle = ball
        g.shadowColor = '#ffc430'
        g.shadowBlur = unit * .6
        g.beginPath()
        g.arc(center.x, center.y, r, 0, Math.PI*2)
        g.fill()
        g.shadowBlur = 0
      } else {
        const tint = colors[side]
        for (let i = 1; i <= 9; i++) ring(x, y, i * .07, .68, i === 9 ? tint : i === 3 ? '#e8ffff' : '#0d1430')
        ring(x, y, .64, .51, '#1a244a')
        ring(x, y, .72, .3, tint)
        if (room.me === id) {
          const p = project(x,y,1.7)
          label(TR('YOU','ТЫ'), p.x, p.y, Math.max(11, unit * .39), tint)
        }
      }
    }
    const size = Math.max(15, Math.min(w / 18, h / 26))
    label('F L U X   /   B A S I N', w/2, h*.07, size*.74)
    label('0' + state.scores[0], w/2-size*1.7, h*.14, size*1.6, colors[0])
    label('0' + state.scores[1], w/2+size*1.7, h*.14, size*1.6, colors[1])
    label('·', w/2, h*.14, size*1.4)
    const tip = state.pilots.length === 1 ? TR('Practice · Invite a rival', 'Разминка · Позови соперника') :
      TR('Push into the other goal · First to 5', 'Забей в чужие ворота · До 5 голов')
    label(tip, w/2, h*.94, size*.73, colors[self?.side ?? 0])
    if (state.pause > 0) {
      const won = Math.max(...state.scores) === limit
      label(won ? TR('MATCH POINT!', 'ПОБЕДА!') : TR('GOAL!', 'ГОЛ!'), w/2, h*.47, size*1.65, '#ffe68c')
    }
    screen.setAttribute('aria-label', 'Flux Basin · ' + state.pilots.length + '/2 · ' + state.scores.join('–'))
    unot.ready()
  }
  requestAnimationFrame(draw)
}
void play().catch(() => unot.loadFailed())
