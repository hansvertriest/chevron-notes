/**
 * Bar commands: input that starts with `/word`, where `word` is a known
 * command. Anything else, such as `/etc/hosts` or `/nowhere`, stays text
 * for a note, so existing notes keep their meaning.
 */

export const COMMANDS = {
  now: 'Start a todo: the one you name, or the next one',
  stop: 'Stop the timer',
  next: 'Stop, and start the next todo',
  done: 'Finish the running todo and start the next',
  today: 'Open the Day view',
  wrap: 'Open the end-of-day review',
} as const

export type CommandName = keyof typeof COMMANDS

export interface Command {
  name: CommandName
  /** What follows the command word, trimmed; empty when nothing does. */
  arg: string
}

const isCommand = (w: string): w is CommandName => Object.hasOwn(COMMANDS, w)

/** The only command that reads what follows it. */
const TAKES_ARG: ReadonlySet<CommandName> = new Set(['now'])

/**
 * The command typed, or null when the input is text for a note. A command
 * that takes no argument followed by text, like `/next steps for launch`,
 * is a note, so the text is never swallowed.
 */
export function parseCommand(input: string): Command | null {
  const m = /^\s*\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(input)
  if (!m) return null
  const name = m[1]!.toLowerCase()
  if (!isCommand(name)) return null
  const arg = (m[2] ?? '').trim()
  if (arg && !TAKES_ARG.has(name)) return null
  return { name, arg }
}

/**
 * Commands to suggest while the command word is being typed: those starting
 * with what follows `/`. None once a known command is typed in full, so ↵
 * runs it, and none once a space follows.
 */
export function commandSuggestions(input: string): { name: CommandName; hint: string }[] {
  const m = /^\s*\/([a-z]*)$/i.exec(input)
  if (!m) return []
  const typed = m[1]!.toLowerCase()
  if (isCommand(typed)) return []
  return (Object.keys(COMMANDS) as CommandName[])
    .filter((n) => n.startsWith(typed))
    .map((name) => ({ name, hint: COMMANDS[name] }))
}

/** `@better logging` names a note; the query is its text without the `@`. */
export function commandQuery(arg: string): { query: string; note: boolean } {
  const note = arg.startsWith('@')
  return { query: (note ? arg.slice(1) : arg).trim(), note }
}
