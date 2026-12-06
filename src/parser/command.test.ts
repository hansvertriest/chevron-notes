import { describe, expect, it } from 'vitest'
import { commandQuery, commandSuggestions, parseCommand } from './command'

describe('parseCommand', () => {
  it('reads known commands, with and without an argument', () => {
    expect(parseCommand('/now')).toEqual({ name: 'now', arg: '' })
    expect(parseCommand('  /now  review pr ')).toEqual({ name: 'now', arg: 'review pr' })
    expect(parseCommand('/now @better logging')).toEqual({ name: 'now', arg: '@better logging' })
    expect(parseCommand('/STOP')).toEqual({ name: 'stop', arg: '' })
    for (const n of ['stop', 'next', 'done', 'today', 'wrap']) expect(parseCommand(`/${n}`)?.name).toBe(n)
  })

  it('leaves unknown words and paths as text', () => {
    for (const text of ['/etc/hosts', '/nowhere', '/now/later', '/', '/ now', 'now', 'TODO: /now', '/toString', '/constructor'])
      expect(parseCommand(text)).toBeNull()
  })

  it('leaves text after a command that takes no argument as a note', () => {
    for (const text of ['/next steps for launch', '/done with the draft', '/stop the press', '/today was good', '/wrap up gifts'])
      expect(parseCommand(text)).toBeNull()
    expect(parseCommand('/next  ')).toEqual({ name: 'next', arg: '' })
  })
})

describe('commandSuggestions', () => {
  it('suggests commands while the word is typed', () => {
    expect(commandSuggestions('/').map((s) => s.name)).toEqual(['now', 'stop', 'next', 'done', 'today', 'wrap'])
    expect(commandSuggestions('/n').map((s) => s.name)).toEqual(['now', 'next'])
    expect(commandSuggestions('/e')).toEqual([])
  })

  it('stops suggesting once a command is complete, an argument starts, or it is not a command', () => {
    expect(commandSuggestions('/now')).toEqual([])
    expect(commandSuggestions('/now ')).toEqual([])
    expect(commandSuggestions('/etc/hosts')).toEqual([])
    expect(commandSuggestions('hello /n')).toEqual([])
  })
})

describe('commandQuery', () => {
  it('tells a note reference from plain text', () => {
    expect(commandQuery('@better logging')).toEqual({ query: 'better logging', note: true })
    expect(commandQuery('pr')).toEqual({ query: 'pr', note: false })
  })
})
