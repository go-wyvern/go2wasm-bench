// Compare raw samples, rounding only the displayed values. For build time,
// less is better, but the displayed differences still have their usual signs.
export function compareGame(id, before, after, key, direction, same) {
  function read(row) {
    const wasm = row?.['wasm'+key], ixgo = row?.['ixgo'+key]
    const gap = Number.isFinite(wasm) && Number.isFinite(ixgo) ? wasm-ixgo : null
    return {wasm, ixgo, gap}
  }
  const a = read(before), b = read(after)
  const change = !same && Number.isFinite(a.wasm) && Number.isFinite(b.wasm) ? b.wasm-a.wasm : null
  function group() {
    if (b.gap == null || (!same && a.gap == null)) return 'missing'
    const now = direction*b.gap
    if (same) return now > 0 ? 'ahead' : now < 0 ? 'behind' : 'tied'
    const was = direction*a.gap
    if (was < 0 && now > 0) return 'overtook'
    if (was < 0 && now < 0 && direction*change > 0) return 'improved'
    if (was > 0 && now > 0) return 'ahead'
    if (was > 0 && now < 0) return 'fell'
    if (was < 0 && now < 0) return 'behind'
    return 'tied'
  }
  return {id,a,b,change,group:group()}
}

export function renderComparison(container, {a,b,roster,from,to,lang,t,esc,names,metric='fps',onMetric,onGame}) {
  const metrics = new Map([
    ['fps', ['Fps',t('Draw rate (FPS)','绘制帧率 (FPS)')]],
    ['ups', ['Ups',t('Logic updates (UPS)','逻辑更新 (UPS)')]],
    ['p90', ['P90','P90 FPS']],
    ['speed', ['Speed',t('Simulation speed (×)','模拟倍速 (×)')]],
    ['build', ['Ms',t('Build time (ms)','编译耗时 (ms)')]]
  ])
  const same = from === to
  const groups = {
    overtook:t('Moved ahead of ixgo','从落后到领先'),
    improved:t('Still behind, but faster','仍落后，自身提速'),
    ahead:same ? t('Ahead of ixgo','领先 ixgo') : t('Stayed ahead','保持领先'),
    fell:t('Fell behind ixgo','从领先到落后'),
    behind:same ? t('Behind ixgo','落后于 ixgo') : t('Still behind, no improvement','仍落后，自身未提速'),
    tied:same ? t('Tied','持平') : t('Tied at A or B','A 或 B 持平'),
    missing:t('Insufficient data','数据不足')
  }
  const column = [t('Game','游戏'),'go2wasm','ixgo',t('Gap','对比差值'),t('Change','自身变化')]
  const head = column.map(c=>`<th scope="col">${c}</th>`).join('')
  const sha = rev => `<code title="${esc(rev)}">${esc(rev.slice(0,7))}</code>`
  const note = same ? t('Same commit. No change to compare.','同一提交，不计算自身变化。') :
    t('Change is go2wasm at B minus A.','自身变化为 go2wasm 的 B 值减去 A 值。')
  container.innerHTML = `<div class="delta-controls">
    <label>${t('Metric','比较指标')}<select>${[...metrics].map(([id,[,label]])=>
      `<option value="${id}">${label}</option>`).join('')}</select></label>
    <div class="delta-legend">${same ? `A = B ${sha(to)}` :
      `${t('Top','上行')} B ${sha(to)} <span>${t('Below','下行')} A ${sha(from)}</span>`}</div>
  </div>
  <p class="note">${t('Gap is go2wasm minus ixgo. ','对比差值为 go2wasm 减去 ixgo。')}${note}
    <span data-direction></span></p>
  <div data-groups></div>`
  const select = container.querySelector('select')
  if (metrics.has(metric)) select.value = metric
  function draw() {
    const [key] = metrics.get(select.value)
    const direction = key==='Ms' ? -1 : 1
    const digits = key==='Speed' ? 3 : 2
    container.querySelector('[data-direction]').textContent = direction < 0 ?
      t('Lower is better.','耗时越低越好。') : t('Higher is better.','数值越高越好。')
    const rows = roster.map(id=>compareGame(id,a.get(id),b.get(id),key,direction,same))
    function format(n, signed) {
      if (!Number.isFinite(n)) return '—'
      const sign = !signed || !n ? '' : n>0 ? '+' : '−'
      const v = Math.abs(n), rounded = v.toFixed(digits)
      // Preserve the sign and scale when a difference rounds to zero.
      return sign+(v && Number(rounded)===0 ? v.toPrecision(2) : rounded)
    }
    function color(n) {
      return n == null || n===0 ? '' : direction*n>0 ? 'gain' : 'loss'
    }
    function row({id,a,b,change}) {
      const titles = names?.[id]
      const name = titles?.[lang==='zh' ? 1 : 0] || titles?.[0] || titles?.[1] || t('Game','游戏')
      const cells = ['wasm','ixgo','gap'].map(k=>{
        const gap = k==='gap'
        return `<td class="${gap ? color(b[k]) : ''}">${format(b[k],gap)}${same ? '' :
          `<small>${format(a[k],gap)}</small>`}</td>`
      }).join('')
      return `<tr><td><button type="button" data-game="${esc(id)}" aria-controls="game-history"
        title="${t('View history','查看历史')}">${esc(name)}<small>${esc(id)}</small></button></td>
        ${cells}<td class="${color(change)}">${format(change,true)}</td></tr>`
    }
    container.querySelector('[data-groups]').innerHTML = Object.entries(groups).map(([group,label])=>{
      const list = rows.filter(r=>r.group===group)
      if (!list.length) return ''
      const order = r => group==='improved' ? r.change : r.b.gap
      if (group!=='missing') list.sort((x,y)=>direction*(order(y)-order(x)))
      const title = label+' · '+list.length
      return `<div class="delta-group" data-group="${group}"><h3>${title}</h3>
        <div class="delta-table"><table aria-label="${title}"><thead><tr>${head}</tr></thead>
          <tbody>${list.map(row).join('')}</tbody></table></div></div>`
    }).join('') || `<p class="note">${t('No games to compare.','暂无可比较的游戏。')}</p>`
  }
  select.onchange = ()=>{ draw(); onMetric(select.value) }
  container.onclick = e=>{
    const button = e.target.closest('button[data-game]')
    if (button) onGame(button.dataset.game)
  }
  draw()
}
