import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';

// Returning visitors look for Sign in in the top corner; the page itself invites newcomers to create an account.
export const landingHeaderHTML = () => `<header class="landing-header">
  <p class="signin-brand"><img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</p>
  <button type="button" class="text-button landing-sign-in" data-landing="sign-in">${t.signIn}</button>
</header>`;

export const landingIntroHTML = () => {
  const [before, highlight, after] = t.landingHeadline;
  return `<div class="landing-intro">
  <h1 class="landing-headline">${before}<em>${highlight}</em>${after}</h1>
  <p class="landing-lede">${t.landingLede}</p>
  <ul class="landing-points">${t.landingPoints.map(([title, text]) => `<li>${icon('check')}<span><strong>${title}</strong> ${text}</span></li>`).join('')}</ul>
</div>`;
};

// A small board drawn from the theme's colours, so it matches whichever theme is on. It plays itself, adding and
// completing tasks and switching categories, until the visitor touches it; then it is theirs to try. Nothing is saved.
export const landingDemoHTML = () => `<figure class="landing-demo">
  <div class="landing-shot" role="group" aria-label="${t.landingDemo.label}">
    <div class="landing-demo-tabs">${t.landingDemo.categories.map(({ name }, index) =>
      `<button type="button" class="landing-demo-tab" data-demo-category="${index}" aria-pressed="${index === 0}">${e(name)}</button>`).join('')}
      <span class="landing-demo-more" aria-hidden="true">${icon('chevron-down')}</span>
    </div>
    <div class="landing-demo-board"></div>
  </div>
  <figcaption class="landing-demo-caption">${t.landingDemo.caption}</figcaption>
</figure>`;

let lastId = 0;
const sampleBoard = () => t.landingDemo.categories.map(({ lists }) => lists.map(({ name, tasks, done = 0 }) => ({
  name, done, tasks: tasks.map(title => ({ id: ++lastId, title })),
})));

const taskHTML = task => `<li class="landing-demo-task" data-demo-task="${task.id}"><label>
  <input type="checkbox"><span class="landing-demo-box">${icon('check')}</span><span class="landing-demo-title">${e(task.title)}</span>
</label></li>`;

const listHTML = (list, index) => `<section class="landing-demo-list" data-demo-list="${index}" aria-label="${e(list.name)}">
  <header><h3>${e(list.name)}</h3>${icon('dots')}</header>
  <button type="button" class="landing-demo-add" data-demo-add>${icon('plus')}<span>${t.addTask}</span></button>
  <ul>${list.tasks.map(taskHTML).join('')}</ul>
  <p class="landing-demo-completed"${list.done ? '' : ' hidden'}>${icon('chevron-right')}<span>${p.completed(list.done)}</span></p>
</section>`;

const ease = 'cubic-bezier(.2,.8,.2,1)';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fromHTML = html => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return /** @type {HTMLElement} */ (template.content.firstElementChild);
};

/** @param {HTMLElement | null} root */
export function startLandingDemo(root) {
  if (!root) return;
  const board = /** @type {HTMLElement} */ (root.querySelector('.landing-demo-board'));
  const tabs = [...root.querySelectorAll('[data-demo-category]')];
  let categories = sampleBoard();
  let current = 0;
  let playing = !reducedMotion();
  const animate = (element, frames, duration) => reducedMotion()
    ? Promise.resolve() : element.animate(frames, { duration, easing: ease }).finished.catch(() => {});

  // The board holds still while the tab is hidden or a panel such as Sign in is open over it, so the visitor comes
  // back to it where they left it.
  const whilePaused = async () => {
    while (playing && (document.hidden || document.querySelector('dialog[open]'))) await sleep(250);
  };
  const lists = () => categories[current];
  const listElement = index => /** @type {HTMLElement} */ (board.querySelector(`[data-demo-list="${index}"]`));

  function showCategory(index, slide = false) {
    const direction = Math.sign(index - current) || 1;
    current = index;
    tabs.forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
    board.innerHTML = lists().map(listHTML).join('');
    if (slide) void animate(board, [{ opacity: 0, translate: `${direction * 16}px 0` }, { opacity: 1, translate: '0 0' }], 280);
  }

  async function complete(row) {
    if (!row?.isConnected || row.classList.contains('done')) return;
    const list = lists()[row.closest('[data-demo-list]').dataset.demoList];
    const id = Number(row.dataset.demoTask);
    list.tasks = list.tasks.filter(task => task.id !== id);
    list.done++;
    row.classList.add('done');
    row.querySelector('input').checked = true;
    row.querySelector('input').disabled = true;
    const counter = row.closest('[data-demo-list]').querySelector('.landing-demo-completed');
    if (!reducedMotion()) {
      await sleep(600);
      if (!row.isConnected) return;
      await animate(row, [{ height: `${row.offsetHeight}px`, opacity: 1 }, { height: '0px', opacity: 0 }], 240);
    }
    row.remove();
    counter.hidden = false;
    counter.querySelector('span').textContent = p.completed(list.done);
    void animate(counter, [{ scale: 1 }, { scale: 1.06, color: 'var(--accent-text)' }, { scale: 1 }], 360);
  }

  // A new task row at the top of a list: typed by the demo itself, or a real field the visitor types into.
  function draftRow(listIndex, typedByDemo) {
    const ul = listElement(listIndex).querySelector('ul');
    const row = fromHTML(`<li class="landing-demo-task landing-demo-draft${typedByDemo ? ' auto' : ''}">
      <span class="landing-demo-box" aria-hidden="true"></span>${typedByDemo
        ? '<span class="landing-demo-title landing-demo-typing" aria-hidden="true"></span>'
        : `<input type="text" class="landing-demo-title" aria-label="${t.landingDemo.newTask}" maxlength="60" enterkeyhint="done">`}
    </li>`);
    ul.prepend(row);
    void animate(row, [{ height: '0px', opacity: 0 }, { height: `${row.offsetHeight}px`, opacity: 1 }], 200);
    return row;
  }

  // Removing a focused field fires its blur, which would add the task a second time; the first call wins.
  function addTask(row, title) {
    if (!row.isConnected || row.dataset.settled) return;
    row.dataset.settled = 'true';
    const listIndex = row.closest('[data-demo-list]').dataset.demoList;
    title = title.trim();
    if (!title) return row.remove();
    const task = { id: ++lastId, title };
    lists()[listIndex].tasks.unshift(task);
    const added = fromHTML(taskHTML(task));
    row.replaceWith(added);
    return added;
  }

  async function typeTask(listIndex, title) {
    const row = draftRow(listIndex, true);
    const text = row.querySelector('.landing-demo-typing');
    for (const character of title) {
      await sleep(45 + Math.random() * 60);
      await whilePaused();
      if (!playing || !row.isConnected) return;
      text.textContent += character;
    }
    await sleep(350);
    if (playing && row.isConnected) addTask(row, title);
  }

  // The demo hovers a task for a moment before ticking it, like a pointer would.
  async function tick(listIndex, position) {
    const row = listElement(listIndex)?.querySelectorAll('.landing-demo-task:not(.landing-demo-draft)')[position];
    if (!row) return;
    row.classList.add('pressing');
    await sleep(350);
    row.classList.remove('pressing');
    if (playing) await complete(row);
  }

  async function play() {
    const [first, second] = t.landingDemo.typed;
    const steps = [
      [1200, () => typeTask(0, first)],
      [600, () => tick(0, 2)],
      [500, () => tick(1, 0)],
      [1500, () => showCategory(1, true)],
      [1000, () => tick(0, 1)],
      [1500, () => showCategory(2, true)],
      [800, () => typeTask(0, second)],
      [500, () => tick(1, 0)],
      [2400, () => { categories = sampleBoard(); showCategory(0, true); }],
    ];
    while (playing) {
      for (const [delay, step] of steps) {
        await sleep(delay);
        await whilePaused();
        if (!playing || !root.isConnected) return;
        await step();
      }
    }
  }

  // Any touch, click or key on the board hands it to the visitor.
  const takeOver = () => {
    if (!playing) return;
    playing = false;
    for (const row of board.querySelectorAll('.landing-demo-draft.auto')) row.remove();
    for (const row of board.querySelectorAll('.pressing')) row.classList.remove('pressing');
  };
  root.addEventListener('pointerdown', takeOver);
  root.addEventListener('focusin', takeOver);

  root.addEventListener('click', event => {
    const target = /** @type {HTMLElement} */ (event.target);
    const tab = target.closest('[data-demo-category]');
    if (tab) return showCategory(Number(tab.dataset.demoCategory), true);
    const add = target.closest('[data-demo-add]');
    if (!add) return;
    const section = add.closest('[data-demo-list]');
    const existing = section.querySelector('.landing-demo-draft input');
    (existing ?? draftRow(section.dataset.demoList, false).querySelector('input')).focus();
  });
  root.addEventListener('change', event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.type === 'checkbox' && input.checked) void complete(input.closest('.landing-demo-task'));
  });
  root.addEventListener('keydown', event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (!input.matches('.landing-demo-draft input')) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      const section = input.closest('[data-demo-list]');
      addTask(input.closest('li'), input.value);
      // Like the real board, Enter leaves a fresh field ready for the next task.
      draftRow(section.dataset.demoList, false).querySelector('input').focus();
    } else if (event.key === 'Escape') {
      // Escape cancels the new task without closing anything around the board.
      event.preventDefault();
      event.stopPropagation();
      const add = input.closest('[data-demo-list]').querySelector('[data-demo-add]');
      const row = input.closest('li');
      row.dataset.settled = 'true';
      row.remove();
      add.focus();
    }
  });
  root.addEventListener('focusout', event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.matches('.landing-demo-draft input') && input.isConnected) addTask(input.closest('li'), input.value);
  });

  showCategory(0);
  if (playing) void play();
}
