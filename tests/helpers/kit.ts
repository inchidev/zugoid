export const sample = {
  format: 'zugoid-kit-v1', publisher: 'example.org', id: 'review', version: '1.0.0',
  requires: { features: ['kits.core.v1'] },
  inputs: [{ key: 'model', kind: 'model', tools: true }, { key: 'reviewer', kind: 'localRole', permissions: ['sendMessages'] }],
  resources: [
    { key: 'desk', kind: 'channel', name: 'review', visibility: 'private', topic: 'Review work' },
    { key: 'critic', kind: 'agent', name: 'Reviewer', instructions: 'Check assets', roleRef: 'reviewer', modelRef: 'model' },
  ],
  requestedAccess: [{ subjectRef: 'critic', targetRef: 'desk', actions: ['read'] }],
}
