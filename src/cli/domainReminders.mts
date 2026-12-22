// The process entry of the daily domain expiry reminder: wiring only. Everything it decides is in src/reminders/.
import { runDomainReminders } from '../reminders/command.mts'

process.exitCode = await runDomainReminders(process)
