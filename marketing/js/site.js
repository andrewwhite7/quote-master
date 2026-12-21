(function () {
  const $ = (sel, root = document) => root.querySelector(sel)
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

  const menuBtn = $('[data-menu-toggle]')
  const mobileNav = $('[data-mobile-nav]')
  if (menuBtn && mobileNav) {
    menuBtn.addEventListener('click', () => {
      const open = mobileNav.classList.toggle('open')
      menuBtn.setAttribute('aria-expanded', String(open))
      menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu')
    })
    $$('a', mobileNav).forEach((a) => a.addEventListener('click', () => {
      mobileNav.classList.remove('open')
      menuBtn.setAttribute('aria-expanded', 'false')
    }))
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !mobileNav.classList.contains('open')) return
      mobileNav.classList.remove('open')
      menuBtn.setAttribute('aria-expanded', 'false')
      menuBtn.setAttribute('aria-label', 'Open menu')
      menuBtn.focus()
    })
  }

  $$('[data-faq]').forEach((item) => {
    const btn = $('button', item)
    btn.addEventListener('click', () => {
      const open = item.classList.toggle('open')
      btn.setAttribute('aria-expanded', String(open))
    })
  })

  const present = $('[data-present]')
  if (present) {
    const tiers = { good: 489, better: 689, best: 989 }
    const extra = 89
    const totalEl = $('[data-present-total]', present)
    const pad = $('[data-sign-pad]', present)
    const chips = $('[data-present-chips]', present)
    const extraBox = $('[data-present-extra]', present)
    const signedLabel = $('[data-signed-label]', present)
    const money = (n) => '$' + n.toLocaleString('en-US')

    const selected = () => ($('input[name="tier"]:checked', present) || {}).value || 'better'
    const currentTotal = () => tiers[selected()] + (extraBox && extraBox.checked ? extra : 0)
    const renderTotal = () => { totalEl.textContent = money(currentTotal()) }

    const sign = () => {
      pad.classList.add('drawn')
      chips.hidden = false
      signedLabel.textContent = 'Signed · ' + selected().replace(/^\w/, (c) => c.toUpperCase())
    }
    const reset = () => {
      pad.classList.remove('drawn')
      chips.hidden = true
      const path = $('path', pad)
      if (path) {
        path.style.animation = 'none'
        void path.offsetWidth
        path.style.animation = ''
      }
    }
    const onChange = () => {
      renderTotal()
      if (!chips.hidden) reset()
    }

    $$('input[name="tier"]', present).forEach((input) => {
      input.addEventListener('change', onChange)
    })
    extraBox && extraBox.addEventListener('change', onChange)
    $('[data-present-sign]', present).addEventListener('click', sign)
    $('[data-present-reset]', present).addEventListener('click', reset)
    pad.addEventListener('click', sign)
    renderTotal()
  }

  $$('[data-theater]').forEach((theater) => {
    const tabs = $$('[role="tab"]', theater)
    const panels = $$('[data-theater-panel]', theater)
    const activate = (id) => {
      tabs.forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.tab === id)))
      panels.forEach((panel) => panel.classList.toggle('active', panel.dataset.theaterPanel === id))
    }
    tabs.forEach((tab) => tab.addEventListener('click', () => activate(tab.dataset.tab)))
  })

  const calc = $('[data-spring-calc]')
  if (calc && window.SquatchSpring) {
    const S = window.SquatchSpring
    const wireSel = $('[name="wire"]', calc)
    const idSel = $('[name="id"]', calc)
    const lenInp = $('[name="length"]', calc)
    const htSel = $('[name="height"]', calc)
    const drumSel = $('[name="drum"]', calc)
    S.WIRE_SIZES.forEach((w) => {
      const opt = document.createElement('option')
      opt.value = String(w)
      opt.textContent = S.wireLabel(w)
      if (w === 0.2343) opt.selected = true
      wireSel.appendChild(opt)
    })
    S.INSIDE_DIAMETERS.forEach((id) => {
      const opt = document.createElement('option')
      opt.value = String(id)
      opt.textContent = id + '"'
      if (id === 2) opt.selected = true
      idSel.appendChild(opt)
    })
    S.DOOR_HEIGHTS.forEach((h) => {
      const opt = document.createElement('option')
      opt.value = String(h)
      opt.textContent = S.formatFeet(h)
      if (h === 84) opt.selected = true
      htSel.appendChild(opt)
    })
    S.DRUM_PRESETS.forEach((d) => {
      const opt = document.createElement('option')
      opt.value = String(d.diameter)
      opt.textContent = d.label
      if (d.diameter === 4) opt.selected = true
      drumSel.appendChild(opt)
    })

    const ipptEl = $('[data-out-ippt]', calc)
    const turnsEl = $('[data-out-turns]', calc)
    const cycEl = $('[data-out-cycles]', calc)
    const noteEl = $('[data-out-note]', calc)
    const quoteLine = $('[data-quote-line]')
    const quoteSpec = $('[data-quote-spec]')

    const read = () => {
      const wire = Number(wireSel.value)
      const insideDiameter = Number(idSel.value)
      const length = Number(lenInp.value)
      const height = Number(htSel.value)
      const drum = Number(drumSel.value)
      const turns = S.designTurns(height, drum)
      if (!length || length <= 0) return null
      const result = S.evaluateSpring({ wire, insideDiameter, length }, turns)
      return { ...result, turns, drum, height }
    }
    const render = () => {
      const r = read()
      if (!r) {
        ipptEl.textContent = '—'
        turnsEl.textContent = '—'
        cycEl.textContent = '—'
        noteEl.textContent = 'Enter a length to calculate IPPT, turns, and cycles.'
        return
      }
      ipptEl.textContent = r.ippt.toFixed(2)
      turnsEl.textContent = String(r.turns)
      cycEl.textContent = S.cycleLabel(r.cycles)
      const one = Math.round(S.balancedWeight(r.ippt, r.drum, r.turns))
      const two = Math.round(S.balancedWeight(r.ippt * 2, r.drum, r.turns))
      noteEl.textContent = `A matched pair at this wind balances about ${two} lb. One spring balances about ${one} lb. Guide only — verify against your spring chart.`
      calc.dataset.spec = `${S.wireLabel(r.wire)} × ${r.insideDiameter} × ${r.length}" · ${r.ippt} IPPT · ${r.turns} turns · ${S.cycleLabel(r.cycles)} cycles`
    }
    ;[wireSel, idSel, lenInp, htSel, drumSel].forEach((el) => el.addEventListener('input', render))
    $('[data-add-quote]', calc).addEventListener('click', () => {
      const r = read()
      if (!r || !quoteLine) return
      quoteSpec.textContent = calc.dataset.spec
      quoteLine.classList.add('show')
    })
    render()
  }
})()
