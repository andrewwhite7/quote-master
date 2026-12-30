import { describe, expect, it } from 'vitest'
import {
  dataHasAssignee,
  formatJobAssignees,
  jobAssigneeIds,
  jobAssigneeNames,
  jobHasAssignee,
  jobIsUnassigned,
  keepSavedAssignees,
  writeJobAssignees,
} from '../../app/utils/jobAssignees'

describe('job assignees', () => {
  it('reads an old job that only has assigneeId as a one-item list', () => {
    expect(jobAssigneeIds({ assigneeId: 'tech-1', assigneeName: 'Tess' })).toEqual(['tech-1'])
    expect(jobAssigneeNames({ assigneeId: 'tech-1', assigneeName: 'Tess' })).toEqual(['Tess'])
    expect(jobHasAssignee({ assigneeId: 'tech-1' }, 'tech-1')).toBe(true)
    expect(jobIsUnassigned({ assigneeId: '' })).toBe(true)
  })

  it('reads assigneeIds and keeps the first person on the old fields when writing', () => {
    const job = writeJobAssignees({ assigneeId: '', assigneeName: '' }, ['tech-1', 'tech-2'], ['Tess', 'Blair'])
    expect(job).toMatchObject({
      assigneeIds: ['tech-1', 'tech-2'],
      assigneeNames: ['Tess', 'Blair'],
      assigneeId: 'tech-1',
      assigneeName: 'Tess',
    })
    expect(jobHasAssignee(job, 'tech-2')).toBe(true)
    expect(formatJobAssignees(job)).toBe('Tess, Blair')
    expect(formatJobAssignees({ assigneeName: 'Sam Tech' })).toBe('Sam Tech')
  })

  it('treats an empty assigneeIds array as unassigned', () => {
    expect(jobIsUnassigned({ assigneeId: '', assigneeIds: [] })).toBe(true)
    expect(dataHasAssignee({ assigneeIds: ['tech-2'] }, 'tech-1')).toBe(false)
    expect(dataHasAssignee({ assigneeIds: ['tech-1', 'tech-2'] }, 'tech-2')).toBe(true)
  })

  it('includes a later assigneeId write from an older client', () => {
    expect(jobAssigneeIds({ assigneeId: 'tech-3', assigneeIds: ['tech-1', 'tech-2'] })).toEqual(['tech-1', 'tech-2', 'tech-3'])
  })

  it('puts the saved crew back on a tech write', () => {
    const saved = { assigneeId: 'tech-1', assigneeName: 'Tess', assigneeIds: ['tech-1', 'tech-2'], assigneeNames: ['Tess', 'Blair'] }
    const edited = { assigneeId: 'tech-1', assigneeName: 'Tess', assigneeIds: ['tech-1', 'tech-2', 'tech-3'], assigneeNames: ['Tess', 'Blair', 'Cam'] }
    expect(keepSavedAssignees(edited, saved)).toMatchObject(saved)
  })
})
