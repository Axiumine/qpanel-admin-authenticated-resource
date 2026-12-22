import { describe, expect, it, vi } from 'vitest'

import { runDomainReminders } from '../../src/reminders/command.mts'

vi.mock('../../src/reminders/command.mts', () => ({ runDomainReminders: vi.fn(() => Promise.resolve(1)) }))

describe('src/cli/domainReminders.mts', () => {
  it('runs the reminders on this process and exits with what they answer', async () => {
    const before = process.exitCode

    try {
      await import('../../src/cli/domainReminders.mts')

      expect(runDomainReminders).toHaveBeenCalledWith(process)
      expect(process.exitCode).toBe(1)
    } finally {
      process.exitCode = before
    }
  })
})
