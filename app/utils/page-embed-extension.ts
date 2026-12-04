import { Node } from '@tiptap/core'
import type { Editor, NodeViewRenderer } from '@tiptap/core'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import PageEmbed from '../components/data/PageEmbed.vue'
import { pageEmbed, pageEmbedAttributes, pageEmbedPath } from '~~/shared/page-embeds'
import type { PageEmbed as PageEmbedReference } from '~~/shared/page-embeds'

export function insertPageEmbed(editor: Editor, attrs: PageEmbedReference) {
  const { $to } = editor.state.selection
  const position = $to.depth > 0 ? $to.after(1) : $to.pos
  return editor.chain().focus().insertContentAt(position, { type: 'pageEmbed', attrs }).run()
}

export const PageEmbedExtension = Node.create({
  name: 'pageEmbed',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      kind: { default: null, rendered: false },
      resourceId: { default: null, rendered: false },
      viewId: { default: null, rendered: false },
    }
  },
  parseHTML() {
    return [{
      tag: 'section[data-zugoid-embed]',
      getAttrs: element => pageEmbed(element.getAttribute('data-zugoid-embed'), element.getAttribute('data-resource-id'), element.getAttribute('data-view-id')) ?? false,
    }]
  },
  renderHTML({ node }) {
    const embed = pageEmbed(node.attrs.kind, node.attrs.resourceId, node.attrs.viewId)
    if (!embed) return ['section']
    return ['section', pageEmbedAttributes(embed), ['a', { href: pageEmbedPath(embed) }, embed.kind === 'database' ? 'Open database view' : 'Open app']]
  },
  addNodeView(): NodeViewRenderer {
    return VueNodeViewRenderer(PageEmbed)
  },
})
