// Subastas de ejemplo (subastas.html?preview&ejemplo): viven solo en esta página. No tocan la base de datos ni envían correos.
function wizzDemoClient() {
  const HOUR = 3600e3, iso = t => new Date(t).toISOString(), t0 = Date.now();
  const card = (id, title) => ({ title, image: id + '/front.webp', price: 15000 });
  const bids = list => list.map(([name, amount]) => ({ name, amount, at: iso(t0), mine: false }));
  const auctions = [
    { id: 'messi', title: 'Pack 3 Messi Total Kings', subtitle: 'Pack de 3 cartas. Por separado cuestan $45.000.', state: 'live', start_price: 25000, step: 500, starts_at: iso(t0 - 18 * HOUR), ends_at: iso(t0 + 5.5 * HOUR),
      cards: WIZZ_DEMO_MESSI.map(([id, title]) => card(id, title)), bids: bids([['Camila R.', 28000], ['Diego M.', 26500], ['Camila R.', 25000]]) },
    { id: 'maldini', title: 'Paolo Maldini #479 — All-Time 100 Club', subtitle: 'AC Milan · All-Time 100 Club (Super Rare)', state: 'awaiting_payment', start_price: 8000, step: 500, starts_at: iso(t0 - 30 * HOUR), ends_at: iso(t0 - 6 * HOUR),
      cards: [card('82c786e6-f406-41c9-a724-1eb405f2597d', 'Paolo Maldini #479')], winner: 'Diego M.', bids: bids([['Diego M.', 14500], ['Sofía P.', 12000], ['Diego M.', 8000]]) },
    { id: 'mbappe', title: 'Kylian Mbappé — Euro 2020 Limited Edition', subtitle: 'Francia · Limited Edition', state: 'expired', start_price: 10000, step: 500, starts_at: iso(t0 - 54 * HOUR), ends_at: iso(t0 - 30 * HOUR),
      cards: [card('f50c80f8-8a65-4f8c-a8aa-71b9840c3ad7', 'Kylian Mbappé')], bids: [] }
  ];
  const messi = auctions[0];
  const bid = (name, amount, mine) => {
    messi.bids.unshift({ name, amount, at: iso(Date.now()), mine });
    const extended = new Date(messi.ends_at) - Date.now() < 2 * 60e3;
    if (extended) messi.ends_at = iso(Date.now() + 2 * 60e3);
    return { extended };
  };
  const minimum = a => a.bids.length ? a.bids[0].amount + a.step : a.start_price;
  const close = () => {
    if (messi.state !== 'live') return;
    messi.ends_at = iso(Date.now()); messi.state = 'awaiting_payment'; messi.winner = messi.bids[0].name; messi.pay_due_at = iso(Date.now() + 24 * HOUR); messi.transfer_claimed = false;
  };
  const view = a => ({ ...a, price: a.bids.length ? a.bids[0].amount : null, minimum: minimum(a), bid_count: a.bids.length, bids: a.bids.slice(0, 8),
    my_state: a.winner ? (a.bids[0].mine ? 'winner' : null) : a.state !== 'live' || !a.bids.some(b => b.mine) ? null : a.bids[0].mine ? 'leading' : 'outbid' });
  const calls = {
    wizz_auction_board() { if (new Date(messi.ends_at) <= Date.now()) close(); return { now: iso(Date.now()), fee_permille: 38, me: { active: true, strikes: 0, admin: false }, auctions: auctions.map(view) }; },
    wizz_auction_bid: ({ p_amount }) => bid('Tú', p_amount, true),
    wizz_auction_claim_transfer() { messi.transfer_claimed = true; return null; }
  };
  const bar = document.createElement('section');
  bar.className = 'demo';
  bar.innerHTML = '<b>EJEMPLO.</b> Las ofertas y los nombres son inventados. Nada se guarda, se cobra ni se envía. Haz una oferta por el pack y prueba:<div><button type="button" class="ghost">Que otra persona oferte</button><button type="button" class="ghost">Que termine la subasta</button><button type="button" class="ghost">Empezar de nuevo</button></div>';
  document.querySelector('.top').after(bar);
  document.querySelector('.top a[href^="index.html#"]').href = 'index.html?preview&ejemplo#catalogo';
  const [rival, end, again] = bar.querySelectorAll('button');
  rival.onclick = () => { if (messi.state === 'live') { bid('Diego M.', minimum(messi), false); load(); } };
  end.onclick = () => { close(); load(); };
  again.onclick = () => location.reload();
  return { rpc: async (name, args) => ({ data: calls[name](args), error: null }), auth: { getSession: async () => ({ data: { session: null } }) } };
}
