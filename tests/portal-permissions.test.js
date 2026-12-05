import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canAccessModule } from '../src/lib/roles.js'

test('branch portal allows operations and availability with branch trader access', () => {
  const modules = ['cashbook', 'branches', 'vehicles', 'bookings', 'traders', 'availability']
  assert.deepEqual(modules.filter(id => canAccessModule('branch_manager', id)), ['cashbook', 'vehicles', 'bookings', 'traders', 'availability'])
  assert.equal(canAccessModule('branch_manager', 'branches'), false)
  assert.equal(canAccessModule('president', 'traders'), true)
})
test('only President can open Branches; unknown roles and pages are denied', () => {
  assert.equal(canAccessModule('president', 'branches'), true)
  for (const role of ['driver', 'vice_president', 'departmental_manager', undefined, 'admin']) assert.equal(canAccessModule(role, 'branches'), false)
  assert.equal(canAccessModule('president', 'unknown-page'), false)
})

test('Customs is available to President and branch managers', () => {
  assert.equal(canAccessModule('president','customs'),true)
  assert.equal(canAccessModule('branch_manager','customs'),true)
  for (const role of ['driver','trader','vice_president','departmental_manager',undefined]) {
    assert.equal(canAccessModule(role,'customs'),false)
  }
})
