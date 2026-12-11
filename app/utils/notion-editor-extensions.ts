import { Node, mergeAttributes, type NodeViewRenderer } from '@tiptap/core'
import Highlight from '@tiptap/extension-highlight'
import Image from '@tiptap/extension-image'
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table'
import TaskItem from '@tiptap/extension-task-item'
import TaskList from '@tiptap/extension-task-list'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import ImageBlockView from '../components/data/ImageBlockView.vue'
import { PageEmbedExtension } from './page-embed-extension'

export const NotionImageExtension = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: element => element.getAttribute('data-width') || null,
        renderHTML: attrs => (attrs.width ? { 'data-width': String(attrs.width) } : {}),
      },
      align: {
        default: 'center',
        parseHTML: element => element.getAttribute('data-align') || 'center',
        renderHTML: attrs => (attrs.align && attrs.align !== 'center' ? { 'data-align': String(attrs.align) } : {}),
      },
      caption: {
        default: null,
        parseHTML: element => element.getAttribute('data-caption') || null,
        renderHTML: attrs => (attrs.caption ? { 'data-caption': String(attrs.caption) } : {}),
      },
      attachmentId: {
        default: null,
        parseHTML: element => element.getAttribute('data-attachment-id') || null,
        renderHTML: attrs => (attrs.attachmentId ? { 'data-attachment-id': String(attrs.attachmentId) } : {}),
      },
    }
  },
  addNodeView(): NodeViewRenderer {
    return VueNodeViewRenderer(ImageBlockView)
  },
})

export const CalloutExtension = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      color: {
        default: 'blue',
        parseHTML: element => element.getAttribute('data-callout-color') || 'blue',
        renderHTML: attrs => ({ 'data-callout-color': attrs.color || 'blue' }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-callout]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-callout': '' }, HTMLAttributes), 0]
  },
})

export const ToggleSummaryExtension = Node.create({
  name: 'toggleSummary',
  content: 'inline*',
  defining: true,
  isolating: true,
  parseHTML() {
    return [{ tag: 'summary' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['summary', HTMLAttributes, 0]
  },
})

export const ToggleBodyExtension = Node.create({
  name: 'toggleBody',
  content: 'block+',
  defining: true,
  parseHTML() {
    return [{ tag: 'div[data-toggle-body]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-toggle-body': '' }, HTMLAttributes), 0]
  },
})

export const ToggleExtension = Node.create({
  name: 'toggleBlock',
  group: 'block',
  content: 'toggleSummary toggleBody',
  defining: true,
  addAttributes() {
    return {
      open: {
        default: true,
        parseHTML: element => element.hasAttribute('open'),
        renderHTML: attrs => (attrs.open ? { open: '' } : {}),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'details' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['details', mergeAttributes({ 'data-toggle': '' }, HTMLAttributes), 0]
  },
})

export function createNotionExtensions() {
  return [
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    Highlight,
    NotionImageExtension,
    CalloutExtension,
    ToggleSummaryExtension,
    ToggleBodyExtension,
    ToggleExtension,
    PageEmbedExtension,
  ]
}
