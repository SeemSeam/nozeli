// The first page is also the group's landing page. Admin is an action, not a page.
export const settingsGroups = [
  ['settings-appearance', 'settings-reading-display', 'settings-general'],
  ['settings-provider', 'settings-models', 'settings-initialization'],
  ['settings-agents'],
  ['settings-recovery'],
  ['settings-help', 'settings-update'],
  ['settings-project-reading', 'settings-project-workspace', 'settings-project-confirmations'],
  ['settings-project-tex'],
  ['settings-project-agents'],
];

export function isSettingsSection(section) {
  return section === 'settings-admin' || settingsGroups.some(group => group.includes(section));
}
