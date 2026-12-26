// A floating ring that only says that it has painted.
window.floatRing.on((m) => { if (m.type === 'show') requestAnimationFrame(() => window.floatRing.send({ type: 'painted', turn: m.turn })); });
window.floatRing.send({ type: 'ready' });
