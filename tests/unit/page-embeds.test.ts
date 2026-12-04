// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { expect, it } from 'vitest'
import { insertPageEmbed, PageEmbedExtension } from '../../app/utils/page-embed-extension'
import { sanitizeDocumentHtml } from '../../server/utils/document-content'

it('round-trips embedded resources with surrounding page content', () => {
  const databaseId = '01a237ac-4280-75af-a53b-3cb2d2db0d2c'
  const appId = '01a237ab-7d1a-7c93-9568-a9fb6a9e07cf'
  const extensions = [StarterKit, PageEmbedExtension.extend({ addNodeView: () => null })]
  const editor = new Editor({ extensions, content: '<p>Finance</p>' })
  try {
    const blocks = [
      { type: 'pageEmbed', attrs: { kind: 'database', resourceId: databaseId, viewId: `default:${databaseId}` } },
      { type: 'pageEmbed', attrs: { kind: 'app', resourceId: appId, viewId: null } },
    ]
    expect(insertPageEmbed(editor, { kind: 'database', resourceId: databaseId, viewId: `default:${databaseId}` })).toBe(true)
    expect(editor.commands.setNodeSelection(9)).toBe(true)
    expect(insertPageEmbed(editor, { kind: 'app', resourceId: appId, viewId: null })).toBe(true)
    const html = sanitizeDocumentHtml(editor.getHTML())
    expect(html).toContain('href="/databases?database=')
    expect(html).toContain('href="/apps?app=')
    editor.commands.setContent(html)
    expect(editor.getJSON().content?.filter(node => node.type === 'pageEmbed')).toEqual(blocks)
    expect(editor.getText()).toContain('Finance')
  } finally {
    editor.destroy()
  }
})
