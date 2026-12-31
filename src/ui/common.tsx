import { Callout, Code, Stack, Text } from 'orca'
import type { Failure } from '../shared/types.ts'
import { failureTitle } from './format.ts'

/** An error with its reviewed manual command, when the plugin could not run it itself. */
export function FailureNote({ error }: { error: Failure }) {
  return (
    <Callout tone={error.code === 'cancelled' || error.code === 'unsupported' ? 'warning' : 'danger'} title={failureTitle(error)}>
      <Stack gap="xs">
        <Text>{error.message}</Text>
        {error.command ? (
          <Stack gap="xs">
            <Text muted size="xs">
              You can run this yourself in that workspace’s terminal, then press Recheck:
            </Text>
            <Code block>{error.command}</Code>
          </Stack>
        ) : null}
      </Stack>
    </Callout>
  )
}
