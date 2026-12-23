import { app } from 'electron'
import { join } from 'node:path'
import { DEFAULT_REMINDER, DEFAULT_REMINDER_OPTIONS, type ReminderCommand } from '@shared/dailyReminders'
import { AppStore, requireApp } from './appStore'
import { isObject, type LauncherConfig } from './configValidation'
import { openJsonStore } from './jsonStore'
import { writeFileAtomic } from './atomicFile'
import type { ReminderRecord } from './reminderPolicy'

type Edit = Extract<ReminderCommand, { kind: 'options' | 'settings' | 'copy' }>

function checkedPatch<T extends object>(defaults: T, patch: Partial<T>): Partial<T> {
  if (!isObject(patch) || !Object.keys(patch).length || Object.entries(patch).some(([key, value]) =>
    !Object.hasOwn(defaults, key) || typeof defaults[key as keyof T] !== typeof value)) {
    throw new Error('提醒设置无效')
  }
  return patch
}

export function changeReminder(config: LauncherConfig, command: Edit, now: number): void {
  if (command.kind === 'options') {
    const options = { ...DEFAULT_REMINDER_OPTIONS, ...config.launcher?.reminderOptions,
      ...checkedPatch(DEFAULT_REMINDER_OPTIONS, command.patch) }
    if (options.from === options.until) throw new Error('静默开始和结束时间不能相同')
    config.launcher = { ...config.launcher, reminderOptions: options }
    return
  }
  const target = requireApp(config, command.id)
  const old = target.dailyReminder
  const next = { ...DEFAULT_REMINDER, ...old }
  if (command.kind === 'copy') {
    const source = requireApp(config, command.sourceId)
    if (source.id === target.id || !source.dailyReminder) throw new Error('请重新选择有每日提醒设置的应用')
    Object.assign(next, source.dailyReminder)
  } else {
    Object.assign(next, checkedPatch(DEFAULT_REMINDER, command.patch))
  }
  if (next.lead === 0) throw new Error('请至少提前 1 分钟提醒')
  const rescheduled = !old?.enabled || old.at !== next.at || old.reset !== next.reset
  target.dailyReminder = { ...next, since: rescheduled ? now : old.since }
}

export const saveReminder = (command: Edit, now: number) =>
  AppStore.mutate(config => changeReminder(config, command, now))

export type ReminderLedger = Map<string, ReminderRecord>
const ledgerPath = () => join(app.getPath('userData'), 'daily-reminders.json')

export async function readReminderLedger(): Promise<ReminderLedger> {
  const { data, writable, status } = await openJsonStore<unknown>(ledgerPath(),
    () => ({ version: 1, records: {} }), 'dailyReminders')
  if (!writable || status === 'parse-error' || !isObject(data) || data.version !== 1 || !isObject(data.records)) {
    throw new Error('无法读取每日提醒状态，已暂停通知')
  }
  const result: ReminderLedger = new Map()
  for (const [id, entry] of Object.entries(data.records)) {
    if (!isObject(entry) || Object.values(entry).some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)) {
      throw new Error('每日提醒状态无效，已保留原文件')
    }
    result.set(id, entry)
  }
  return result
}

export async function saveReminderLedger(records: ReminderLedger): Promise<void> {
  await writeFileAtomic(ledgerPath(), JSON.stringify({ version: 1, records: Object.fromEntries(records) }))
}
