// Subastas en preparación, solo para revisarlas en subastas-prueba.html. No tocan la base de datos ni envían correos.
const WIZZ_LOTES = [
  { id: 'messi', start_price: 25000, title: 'Pack 3 Messi Total Kings · Edición Única',
    subtitle: '¡Tres épocas del mejor del mundo en un solo pack! Messi con la Bota de Oro en 2009-10, con el Balón de Oro en 2012 y levantando la copa de LaLiga en 2018-19. Las tres son Edición Única con puntaje perfecto: 100, 100 y 100. Por separado cuestan $45.000 y aquí parten en $25.000. ¿Dejarás que otro se las lleve?',
    cards: [['417bdfb9-3459-4e25-9ac6-ecebc41b832e/front.webp', 'Lionel Messi — Total Kings 2009-10'], ['55bb4963-e1c7-45b8-b45c-aeabb920bff1/front.webp', 'Lionel Messi — Total Kings 2012'], ['6b33f77e-3206-43af-a8b7-d454291040bf/front.webp', 'Lionel Messi — Total Kings 2018-19']] },
  { id: 'bayern', start_price: 5000, title: 'Lote Bayern Múnich · 4 cartas',
    subtitle: '¡El gigante de Baviera en tus manos! Los goles de Harry Kane en versión Chrome, la magia de Ribéry y una muralla de campeones del mundo: Boateng (2014) y Lucas Hernández (2018). Cuatro cartas, un solo ganador.',
    cards: [['bayern-kane', 'Harry Kane — Topps Chrome'], ['bayern-ribery', 'Franck Ribéry #169 — Panini Adrenalyn XL FIFA 365'], ['bayern-hernandez', 'Lucas Hernández BAY8 — Topps Match Attax'], ['bayern-boateng', 'Jérôme Boateng BAY10 — Topps Match Attax']] },
  { id: 'monopoly', start_price: 8000, title: 'Lote Monopoly Prizm Mundial 2026 · 18 cartas',
    subtitle: '¡Pasa por la salida y llévate a las leyendas! Luis Figo, Balón de Oro 2000, junto a cuatro campeones del mundo con España: Piqué, Busquets, Xabi Alonso y David Silva. Además vienen Pepe, Pulisic y 11 cartas más. ¡18 cartas de un solo golpe!',
    cards: [['monopoly', 'Lote Monopoly Prizm Mundial 2026'], ['589cd5f8-6df0-4b6b-b591-847131da571b/front.webp', 'Christian Pulisic S7 (una de las 18)']] },
  { id: 'prizm', start_price: 5000, title: 'Lote Prizm Mundial 2026 · 17 cartas',
    subtitle: '¡Puro brillo mundialista! Singo con reflejo de ondas, Ángel Estrada y Jordi Cortizo con brillo de mosaico, y los rookies Nypan y Cortizo. También Thiaw, Kramarić, Bellegarde, Emegha, Rieder, Circati y 7 cartas más. ¡17 cartas para armar tu propia selección!',
    cards: [['prizm', 'Lote Prizm Mundial 2026']] },
  { id: 'brasil', start_price: 5000, title: 'Lote Brasil · 4 cartas',
    subtitle: '¡La magia del pentacampeón! Encabeza el Rey Pelé, el único futbolista con tres Mundiales ganados, en una foto con un letrero chileno de fondo. Lo acompañan Oscar en Select, Matheus Cunha y Éder Militão. ¡Pura samba para tu colección!',
    cards: [['brasil-pele', 'Pelé — Panini FIFA World Cup 26'], ['brasil-oscar', 'Oscar — Panini Select 2016-17'], ['brasil-cunha', 'Matheus Cunha #415 — Panini x Kayou FIFA World Cup 2026'], ['brasil-militao', 'Éder Militão #45 — Panini x Kayou FIFA World Cup 2026']] },
  { id: 'psg', start_price: 5000, title: 'Lote PSG y Francia · 6 cartas',
    subtitle: '¡París se viste de gala! Kylian Mbappé, campeón del mundo y goleador de Qatar 2022, lidera un lote con Rabiot en Donruss Elite y la mediacancha del PSG: Verratti All-Rounder, Draxler, Gueye y Ander Herrera. Seis cartas y un solo dueño: ¿serás tú?',
    cards: [['psg-mbappe', 'Kylian Mbappé — Panini FIFA World Cup 26'], ['psg-rabiot', 'Adrien Rabiot — Panini Donruss Elite'], ['psg-verratti', 'Marco Verratti PSG3 — Topps Match Attax All-Rounder'], ['psg-draxler', 'Julian Draxler PSG13 — Topps Match Attax'], ['psg-gueye', 'Idrissa Gueye PSG11 — Topps Match Attax'], ['psg-herrera', 'Ander Herrera PSG10 — Topps Match Attax']] }
];
function wizzPruebaClient() {
  const iso = t => new Date(t).toISOString(), t0 = Date.now();
  const lotes = WIZZ_LOTES.map(l => ({ ...l, step: 500, state: 'live', starts_at: iso(t0), ends_at: iso(t0 + 24 * 3600e3), bids: [],
    cards: l.cards.map(([file, title]) => ({ title, image: file.includes('/') ? file : new URL('assets/subastas/' + file + '.webp', location.href).href })) }));
  const calls = {
    wizz_auction_board: () => ({ now: iso(Date.now()), fee_permille: 38, me: { active: true, strikes: 0, admin: false },
      auctions: lotes.map(l => ({ ...l, price: l.bids[0]?.amount, minimum: l.bids[0] ? l.bids[0].amount + l.step : l.start_price, bid_count: l.bids.length, my_state: l.bids[0] ? 'leading' : null })) }),
    wizz_auction_bid: ({ p_auction, p_amount }) => { lotes.find(l => l.id === p_auction).bids.unshift({ name: 'Tú', amount: p_amount, mine: true }); return {}; }
  };
  document.querySelector('.top').insertAdjacentHTML('afterend', '<p class="notice"><b>PRUEBA.</b> Así se verán tus 6 subastas. Todavía no están en la tienda: puedes ofertar para probar, porque nada se guarda ni se cobra.</p>');
  return { rpc: async (name, args) => ({ data: calls[name](args), error: null }) };
}
