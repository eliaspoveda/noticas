const check = '<path d="m5 12 4 4L19 6" pathLength="1"/>';
const paths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  gear: '<path d="M9.7 3h4.6l.6 2.5 1.4.8 2.5-.8 2.3 4-1.9 1.7v1.6l1.9 1.7-2.3 4-2.5-.8-1.4.8-.6 2.5H9.7l-.6-2.5-1.4-.8-2.5.8-2.3-4 1.9-1.7v-1.6L2.9 9.5l2.3-4 2.5.8 1.4-.8z"/><circle cx="12" cy="12" r="3"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  'eye-off': '<path d="m3 3 18 18M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 10 6 10 6a17 17 0 0 1-3 3.2M6.2 8A17 17 0 0 0 2 12s3.6 6 10 6c1.5 0 2.9-.3 4.1-.8M10.2 10.2a2.5 2.5 0 0 0 3.6 3.6"/>',
  back: '<path d="m12 5-7 7 7 7M5 12h14"/>',
  'chevron-down': '<path d="m7 10 5 5 5-5"/>',
  'chevron-left': '<path d="m14 7-5 5 5 5"/>',
  'chevron-right': '<path d="m10 7 5 5-5 5"/>',
  details: '<path d="M3 6h18M3 12h18M3 18h11"/>',
  subtask: '<path d="M5 4v11h14m-5-5 5 5-5 5"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  person: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  edit: '<path d="m14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14z"/>',
  'list-edit': '<path d="M3 5h.01M3 10h.01M3 15h.01M7 5h13M7 10h8M7 15h3M11 21l1-4 7-7 3 3-7 7-4 1zm6.5-9.5 3 3"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
  grip: '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="3"/>',
  check,
  'task-check': '<circle cx="12" cy="12"/>' + check,
};
export const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
