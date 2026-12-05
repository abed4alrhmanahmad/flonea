import { useMemo, useState } from 'react'
import { ChevronDown, CircleAlert, CircleCheck, Eye, EyeOff, ExternalLink, Plus, RotateCcw, Save } from 'lucide-react'
import { DEFAULT_CONTENT } from '../../../data/content.js'
import { FAQ_LIMITS, adminFaqGroups, moveFaqItemWithinCategory } from '../../../lib/faq.js'
import { useStore } from '../../../store/hooks.js'
import { updateContent } from '../../../store/store.js'
import { makeId } from '../../../store/schema.js'
import { useToast } from '../../../context/ToastContext.jsx'
import { useConfirm } from '../../components/ConfirmContext.jsx'
import { useUnsavedChanges } from '../../components/UnsavedChangesContext.jsx'
import { Card, ErrorSummary, PageHeader, ReorderButtons, SelectField, StatusBadge, TextField, Toggle } from '../../components/ui.jsx'
import { deepClone, isEqualJson, moveItem, removeAt, replaceAt } from '../../lib/listUtils.js'
import FaqPreview from './FaqPreview.jsx'
import { publishedCount, validateFaq } from './faqValidation.js'

const NO_CATEGORY = ''
const FOOTER_FAQ_PATH = '/about#faq'

/** One question's editor, opened from its row in the list. */
function QuestionFields({ item, categories, errors, update }) {
  return (
    <div className="adm-form-grid">
      <div className="adm-form-grid__full">
        <TextField
          label="Question"
          value={item.question}
          onChange={(question) => update({ question })}
          error={errors[`faq.${item.id}.question`]}
          maxLength={FAQ_LIMITS.question}
          required
        />
      </div>
      <div className="adm-form-grid__full">
        <TextField
          label="Answer"
          multiline
          rows={5}
          value={item.answer}
          onChange={(answer) => update({ answer })}
          error={errors[`faq.${item.id}.answer`]}
          maxLength={FAQ_LIMITS.answer}
          hint="Plain text. Leave a blank line between paragraphs. Only write what the store can stand behind — delivery times, returns and refunds are promises to customers."
        />
      </div>
      <SelectField
        label="Category"
        value={item.categoryId}
        onChange={(categoryId) => update({ categoryId })}
        error={errors[`faq.${item.id}.categoryId`]}
        options={[{ value: NO_CATEGORY, label: 'Not in a category' }, ...categories.map((c) => ({ value: c.id, label: c.name || c.id }))]}
      />
      <Toggle
        checked={item.published}
        onChange={(published) => update({ published })}
        label={item.published ? 'Published' : 'Draft'}
        description={item.published ? 'Customers can see this question.' : 'Hidden from customers until you publish it.'}
      />
    </div>
  )
}

export default function FaqPage() {
  const { data } = useStore()
  const { notify } = useToast()
  const confirm = useConfirm()

  const [saved, setSaved] = useState(() => deepClone(data.content.about.faq))
  const [draft, setDraft] = useState(() => deepClone(data.content.about.faq))
  const [openId, setOpenId] = useState(null)
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showPreview, setShowPreview] = useState(false)

  const errors = validateFaq(draft)
  const shown = submitted ? errors : {}
  const dirty = !isEqualJson(draft, saved)
  useUnsavedChanges(dirty)

  const groups = useMemo(() => adminFaqGroups(draft), [draft])
  const live = publishedCount(draft)

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }))
  const setItems = (items) => setDraft((d) => ({ ...d, items }))
  const updateItem = (id, patch) => setItems(draft.items.map((i) => (i.id === id ? { ...i, ...patch } : i)))

  // ─── Categories ────────────────────────────────────────────────────────────
  const addCategory = () => {
    const category = { id: makeId('faq-cat'), name: '', enabled: true }
    set({ categories: [...draft.categories, category] })
    setSubmitted(false)
  }
  const updateCategory = (index, patch) => set({ categories: replaceAt(draft.categories, index, { ...draft.categories[index], ...patch }) })
  const moveCategory = (from, to) => set({ categories: moveItem(draft.categories, from, to) })
  const removeCategory = async (index) => {
    const category = draft.categories[index]
    const inside = draft.items.filter((i) => i.categoryId === category.id)
    const ok = await confirm({
      title: `Delete the category “${category.name || 'Untitled category'}”?`,
      message: inside.length
        ? `Its ${inside.length === 1 ? 'question' : `${inside.length} questions`} will be kept and moved out of any category. Nothing changes on the About page until you save.`
        : 'Nothing changes on the About page until you save.',
      confirmLabel: 'Delete category',
      tone: 'danger',
    })
    if (!ok) return
    setDraft((d) => ({
      ...d,
      categories: removeAt(d.categories, index),
      items: d.items.map((i) => (i.categoryId === category.id ? { ...i, categoryId: NO_CATEGORY } : i)),
    }))
  }

  // ─── Questions ─────────────────────────────────────────────────────────────
  const addQuestion = (categoryId) => {
    const item = { id: makeId('faq-q'), categoryId, question: '', answer: '', published: false }
    setItems([...draft.items, item])
    setOpenId(item.id)
    setSubmitted(false)
  }
  const removeQuestion = async (item) => {
    const ok = await confirm({
      title: `Delete “${item.question.trim() || 'this question'}”?`,
      message: `The question and its answer are removed. ${item.published ? 'It is published, so customers can see it today. ' : ''}Nothing changes on the About page until you save.`,
      confirmLabel: 'Delete question',
      tone: 'danger',
    })
    if (!ok) return
    setItems(draft.items.filter((i) => i.id !== item.id))
  }
  const togglePublished = (item) => {
    if (!item.published && !item.answer.trim()) {
      setOpenId(item.id)
      setSubmitted(true)
      return notify({ tone: 'error', title: 'This question has no answer yet', message: 'Write the answer first — an empty answer is never shown to customers.' })
    }
    updateItem(item.id, { published: !item.published })
  }

  // ─── Saving ────────────────────────────────────────────────────────────────
  const save = async () => {
    if (saving) return
    setSubmitted(true)
    if (Object.keys(errors).length) return notify({ tone: 'error', title: 'Please fix the highlighted fields', message: Object.values(errors)[0] })
    setSaving(true)
    // Only the `faq` key is replaced: the rest of the About page content is taken as it is right now,
    // so saving here can never overwrite an edit made on the Content page (or the other way round).
    const result = await updateContent('about', { ...data.content.about, faq: draft }, 'Updated the About page FAQ.')
    setSaving(false)
    if (!result.ok) return notify({ tone: 'error', title: 'The FAQ wasn’t saved', message: result.error })
    setSaved(deepClone(draft))
    setSubmitted(false)
    notify({ title: 'FAQ saved', message: live ? 'The About page shows the published questions now.' : 'Saved. Nothing is published yet, so the section is hidden.' })
  }

  const discard = async () => {
    if (!(await confirm({ title: 'Discard your unsaved FAQ changes?', message: 'The form goes back to the last saved version.', confirmLabel: 'Discard changes', tone: 'danger' }))) return
    setDraft(deepClone(saved))
    setSubmitted(false)
  }

  const restoreDefaults = async () => {
    const ok = await confirm({
      title: 'Restore the suggested FAQ?',
      message: 'This replaces the questions and categories in the form with FLONEA’s suggested set, including its unanswered drafts. Nothing changes on the About page until you save.',
      confirmLabel: 'Restore suggested FAQ',
    })
    if (!ok) return
    setDraft(deepClone(DEFAULT_CONTENT.about.faq))
    setOpenId(null)
    setSubmitted(false)
  }

  // ─── Footer link ───────────────────────────────────────────────────────────
  const footerLinksToFaq = data.content.footer.columns.some((col) => col.links.some((l) => l.to === FOOTER_FAQ_PATH))
  const [fixingFooter, setFixingFooter] = useState(false)
  const pointFooterAtFaq = async () => {
    setFixingFooter(true)
    const columns = data.content.footer.columns.map((col) => ({
      ...col,
      links: col.links.map((l) => (l.to === '/help/faq' ? { ...l, to: FOOTER_FAQ_PATH } : l)),
    }))
    const hasLink = columns.some((col) => col.links.some((l) => l.to === FOOTER_FAQ_PATH))
    // No FAQ link to repoint: add one to the last column instead.
    if (!hasLink && columns.length) {
      const last = columns.length - 1
      columns[last] = { ...columns[last], links: [...columns[last].links, { id: makeId('flink'), label: 'FAQ', to: FOOTER_FAQ_PATH }] }
    }
    const result = await updateContent('footer', { ...data.content.footer, columns }, 'Pointed the footer FAQ link at the About page FAQ.')
    setFixingFooter(false)
    if (!result.ok) return notify({ tone: 'error', title: 'The footer wasn’t saved', message: result.error })
    notify({ title: 'Footer updated', message: 'The footer FAQ link now opens /about#faq.' })
  }

  return (
    <>
      <PageHeader
        title="FAQ"
        description="The questions and answers at the bottom of the About page. Published answers appear on the storefront as soon as you save; drafts stay with you."
        actions={
          <>
            <button type="button" className="btn btn--light btn--sm" onClick={() => setShowPreview((p) => !p)} aria-expanded={showPreview}>
              {showPreview ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />} {showPreview ? 'Hide preview' : 'Preview'}
            </button>
            <a href="/about#faq" target="_blank" rel="noopener noreferrer" className="btn btn--light btn--sm">
              <ExternalLink size={15} aria-hidden="true" /> View page
            </a>
          </>
        }
      />

      {submitted && <ErrorSummary errors={errors} />}

      <div className="adm-stack" style={{ gap: 'var(--space-5)' }}>
        {!live && (
          <p className="adm-note adm-note--warning" role="note">
            <CircleAlert size={15} aria-hidden="true" />
            <span>Nothing is published yet, so the FAQ section is left off the About page entirely. Publish at least one answered question to show it.</span>
          </p>
        )}
        {!footerLinksToFaq && (
          <p className="adm-note" role="note">
            <CircleAlert size={15} aria-hidden="true" />
            <span>
              The footer’s FAQ link doesn’t point here yet.{' '}
              <button type="button" className="adm-link-btn" onClick={pointFooterAtFaq} disabled={fixingFooter}>
                {fixingFooter ? 'Updating the footer…' : 'Point it at /about#faq'}
              </button>{' '}
              — or edit it yourself under Content → Footer.
            </span>
          </p>
        )}

        <Card title="The section" description="The heading, the line under it, and whether the FAQ appears on the About page at all.">
          <div className="adm-form-grid">
            <Toggle
              checked={draft.enabled}
              onChange={(enabled) => set({ enabled })}
              label="Show the FAQ on the About page"
              description={live ? `${live} ${live === 1 ? 'question is' : 'questions are'} published.` : 'Nothing published yet.'}
            />
            <Toggle
              checked={draft.groupByCategory}
              onChange={(groupByCategory) => set({ groupByCategory })}
              label="Group questions under category headings"
              description="Off shows one single list, in the order below."
            />
            <TextField label="Section heading" value={draft.heading} onChange={(heading) => set({ heading })} error={shown['faq.heading']} maxLength={FAQ_LIMITS.heading} required />
            <span />
            <div className="adm-form-grid__full">
              <TextField
                label="Introduction"
                multiline
                rows={2}
                value={draft.intro}
                onChange={(intro) => set({ intro })}
                error={shown['faq.intro']}
                maxLength={FAQ_LIMITS.intro}
                hint="One short line below the heading. Optional."
              />
            </div>
          </div>
        </Card>

        <Card
          title="Categories"
          description="The order here is the order the groups appear in. A category you switch off is hidden, and its questions move to the end of the list."
          actions={
            draft.categories.length < FAQ_LIMITS.categories ? (
              <button type="button" className="btn btn--light btn--sm" onClick={addCategory}>
                <Plus size={14} aria-hidden="true" /> Add category
              </button>
            ) : null
          }
        >
          {draft.categories.length === 0 ? (
            <p className="muted">No categories — every question is shown in one list.</p>
          ) : (
            <ol className="adm-options" role="list">
              {draft.categories.map((category, i) => {
                const count = draft.items.filter((item) => item.categoryId === category.id).length
                return (
                  <li key={category.id} className={`adm-option ${category.enabled ? '' : 'is-disabled'}`}>
                    <div className="adm-form-grid">
                      <TextField
                        label={`Category ${i + 1}`}
                        value={category.name}
                        onChange={(name) => updateCategory(i, { name })}
                        error={shown[`faq.${category.id}.name`]}
                        maxLength={FAQ_LIMITS.categoryName}
                        required
                      />
                      <Toggle
                        checked={category.enabled}
                        onChange={(enabled) => updateCategory(i, { enabled })}
                        label={category.enabled ? 'Shown' : 'Hidden'}
                        description={`${count} ${count === 1 ? 'question' : 'questions'}`}
                      />
                    </div>
                    <ReorderButtons
                      index={i}
                      count={draft.categories.length}
                      label={category.name || `category ${i + 1}`}
                      removeLabel={`Delete the category ${category.name || `${i + 1}`}`}
                      onMove={moveCategory}
                      onRemove={removeCategory}
                    />
                  </li>
                )
              })}
            </ol>
          )}
        </Card>

        {groups.map((group) => (
          <Card
            key={group.id || 'faq-uncategorised'}
            title={group.name || 'Questions'}
            description={group.enabled ? undefined : 'This category is hidden, so these questions are shown after the others.'}
            actions={
              draft.items.length < FAQ_LIMITS.items ? (
                <button type="button" className="btn btn--light btn--sm" onClick={() => addQuestion(group.id)}>
                  <Plus size={14} aria-hidden="true" /> Add question
                </button>
              ) : null
            }
          >
            {group.items.length === 0 ? (
              <p className="muted">No questions in this category yet.</p>
            ) : (
              <ol className="adm-options" role="list">
                {group.items.map((item, i) => {
                  const open = openId === item.id
                  const needsAnswer = !item.answer.trim()
                  return (
                    <li key={item.id} className={`adm-option ${item.published ? '' : 'is-disabled'}`} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}>
                      <div className="adm-stack" style={{ gap: 'var(--space-3)' }}>
                        <div className="adm-inline" style={{ justifyContent: 'space-between' }}>
                          <button type="button" className="adm-faq-row" aria-expanded={open} onClick={() => setOpenId(open ? null : item.id)}>
                            <ChevronDown size={15} aria-hidden="true" className={`adm-faq-row__chevron ${open ? 'is-open' : ''}`} />
                            <span className="adm-faq-row__text">{item.question.trim() || 'Untitled question'}</span>
                          </button>
                          <span className="adm-inline">
                            <StatusBadge status={item.published ? 'active' : 'draft'} label={item.published ? 'Published' : needsAnswer ? 'Draft · needs an answer' : 'Draft'} />
                            <button type="button" className="btn btn--light btn--sm" onClick={() => togglePublished(item)}>
                              {item.published ? 'Unpublish' : 'Publish'}
                            </button>
                          </span>
                        </div>
                        {open && <QuestionFields item={item} categories={draft.categories} errors={shown} update={(patch) => updateItem(item.id, patch)} />}
                      </div>
                      <ReorderButtons
                        index={i}
                        count={group.items.length}
                        label={`question ${i + 1}`}
                        removeLabel={`Delete the question ${item.question.trim() || i + 1}`}
                        onMove={(from, to) => setItems(moveFaqItemWithinCategory(draft.items, item.id, to < from ? 'up' : 'down'))}
                        onRemove={() => removeQuestion(item)}
                      />
                    </li>
                  )
                })}
              </ol>
            )}
          </Card>
        ))}

        {showPreview && <FaqPreview faq={draft} unsaved={dirty} />}
      </div>

      <div className="adm-savebar">
        <span className={`adm-savebar__status ${dirty ? 'is-dirty' : ''}`} role="status">
          {dirty ? <CircleAlert size={15} aria-hidden="true" /> : <CircleCheck size={15} aria-hidden="true" />}
          {dirty ? 'Unsaved FAQ changes' : 'FAQ saved'}
        </span>
        <div className="adm-savebar__actions">
          <button type="button" className="btn btn--light btn--sm" onClick={restoreDefaults}>
            <RotateCcw size={14} aria-hidden="true" /> Restore suggested FAQ
          </button>
          {dirty && (
            <button type="button" className="btn btn--light btn--sm" onClick={discard}>
              Discard
            </button>
          )}
          <button type="button" className="btn btn--sm" onClick={save} disabled={!dirty || saving}>
            <Save size={15} aria-hidden="true" /> {saving ? 'Saving…' : 'Save FAQ'}
          </button>
        </div>
      </div>
    </>
  )
}
