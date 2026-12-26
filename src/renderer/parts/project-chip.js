// The project of a coding session, as a small button in the card of its tool. Both the sidebar and the island use it.

let projectMark = null;
let loading = null;
/** The tiles come with the panels' code, which is only loaded when somebody uses projects. Until then a chip is just the name. */
export function loadMarks() {
  loading ??= import('../panels/project-parts.js').then((m) => { projectMark = m.projectMark; }).catch((error) => console.error('The project marks could not be loaded', error));
  return loading;
}

/** Which project a session belongs to: Map(session id -> { id, name, hint, color, icon }). Empty while projects are switched off. */
export function projectsBySession(list) {
  const map = new Map();
  for (const p of list?.enabled ? list.projects ?? [] : []) for (const s of p.sessions ?? []) map.set(s.id, p);
  return map;
}

/** What of a list can be seen on chips: when this stays the same, no card has to be drawn again. */
export const chipsKey = (map) => JSON.stringify([...map].map(([id, p]) => [id, p.id, p.name, p.color, p.icon]));

/** createChip(onOpen) -> { node, set(project, theme) }. set(null) hides it. */
export function createChip(onOpen) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'chip';
  node.hidden = true;
  const name = document.createElement('bdi');
  let project = null;
  let drawn = '';
  node.addEventListener('click', (event) => {
    event.stopPropagation(); // the line behind it opens the tool
    if (project) onOpen(project.id);
  });
  return {
    node,
    set(next, theme) {
      project = next ?? null;
      node.hidden = !project;
      if (!project) return;
      const key = JSON.stringify([project.name, project.color, project.icon, theme, Boolean(projectMark)]);
      if (key === drawn) return;
      drawn = key;
      name.textContent = project.name;
      node.replaceChildren(...(projectMark ? [projectMark(project, { size: 12, theme })] : []), name);
      node.title = project.hint ? `${project.name} · ${project.hint}` : project.name;
      node.setAttribute('aria-label', `Project ${project.name}`);
    },
  };
}
