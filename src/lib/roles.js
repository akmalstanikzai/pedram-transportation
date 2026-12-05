export const roleLabels = {
  president: 'President',
  branch_manager: 'Branch manager',
  driver: 'Driver',
  trader: 'Trader',
}

export const branchModuleIds = Object.freeze(['cashbook','company','vehicles','bookings','availability','office-documents'])
const presidentModuleIds = Object.freeze([...branchModuleIds,'branches','customs','traders','employees'])

// Use the same explicit permissions for navigation and page rendering.
export function canAccessModule(role, moduleId) {
  if (role === 'president') return presidentModuleIds.includes(moduleId)
  if (role === 'branch_manager') return branchModuleIds.includes(moduleId)
  return false
}

export function getDashboardTitle(role) {
  return `${roleLabels[role] || 'User'} Dashboard`
}
