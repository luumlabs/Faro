import type { Skill, SkillVersion } from './store.ts'
import { topicOf } from './guard.ts'
import { joinTopics, topics } from './topics.ts'
import { say } from '../i18n/index.ts'

export const versionRefusal = () => say('skillTools.versionNoDisponible')

/** A skill on a delicate topic is read only in a run that may know delicate things (`clean`: memory.ts mayKnowSensitive). */
export function mayLoad(skill: Pick<Skill, 'sensitiveCategory' | 'declaredTopic'>, clean: boolean): boolean {
  return clean || !topics(joinTopics(skill.sensitiveCategory, skill.declaredTopic)).length
}

/** Absence is not a declaration of non-sensitive content. Old ledgers did not record the historical scope. */
export function versionScope(version: SkillVersion): { declaredTopic: string | null; sensitiveCategory: string | null } {
  const known = version.declaredTopic !== undefined && version.sensitiveCategory !== undefined
  const declaredTopic = known ? version.declaredTopic! : joinTopics(version.declaredTopic, 'otro')
  const sensitiveCategory = joinTopics(version.sensitiveCategory, topicOf([version.content, ...Object.values(version.files)], declaredTopic))
  return { declaredTopic, sensitiveCategory }
}

export function mayLoadVersion(version: SkillVersion, clean: boolean): boolean {
  return mayLoad(versionScope(version), clean)
}
