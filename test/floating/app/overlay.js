import { createBody } from '../host.js';

const { side, items, notch, anchorY } = await window.edge.getState();
const stage = document.getElementById('stage');
stage.className = side === 'top' ? 'stage notch-stage' : 'stage';
if (side !== 'top') stage.dataset.edge = side;
window.body = createBody({ stage, edge: window.edge, side, items, notch, anchorY, theme: { name: 'original' } });
document.documentElement.dataset.ready = '1';
