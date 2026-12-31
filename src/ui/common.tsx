import { Callout, Code, Row, Stack, Text, type OrcaNode } from 'orca'
import type { Failure } from '../shared/types.ts'
import { failureTitle } from './format.ts'

/**
 * A section's name, set small and in capitals like the labels on OrcaCompass's own diagrams.
 * It is the heading itself, not a line above one. `action` sits at the far end of the same line.
 */
export function SectionLabel({ children, action }: { children: string; action?: OrcaNode }) {
  const label = (
    <Text size="xs" weight="semibold" tone="accent">
      {children.toUpperCase()}
    </Text>
  )
  if (!action) return label
  return (
    <Row justify="between" align="center" gap="xs">
      {label}
      {action}
    </Row>
  )
}

/** A route as OrcaCompass prints one: agent · model · effort, in the code face. */
export function RouteChip({ agent, model, effort }: { agent?: string | null; model?: string | null; effort?: string | null }) {
  const parts = [agent, model, effort].filter((part): part is string => Boolean(part))
  return parts.length ? <Code>{parts.join(' · ')}</Code> : null
}

/** An error with its reviewed manual command, when the plugin could not run it itself. */
export function FailureNote({ error }: { error: Failure }) {
  return (
    <Callout tone={error.code === 'cancelled' || error.code === 'unsupported' ? 'warning' : 'danger'} title={failureTitle(error)}>
      <Stack gap="xs">
        <Text>{error.message}</Text>
        {error.command ? (
          <Stack gap="xs">
            <Text muted size="xs">
              You can run this yourself in that workspace’s terminal, then press Refresh:
            </Text>
            <Code block>{error.command}</Code>
          </Stack>
        ) : null}
      </Stack>
    </Callout>
  )
}
