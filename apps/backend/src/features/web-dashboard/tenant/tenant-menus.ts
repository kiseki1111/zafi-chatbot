// ponytail: satu sumber kebenaran menu default tenant di backend (tanpa modul opsional properti/transport)
export const BASE_TENANT_MENUS = [
  'overview',
  'chatbot',
  'products',
  'knowledge',
  'crm',
  'followup',
  'settings',
] as const;

export function defaultEnabledMenus(category?: string | null): string[] {
  const extra =
    category === 'properti'
      ? ['availability']
      : category === 'transport'
        ? ['bus_layout']
        : [];
  return [...BASE_TENANT_MENUS, ...extra];
}
