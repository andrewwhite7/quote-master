import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { summitId, summitTech } from '../../scripts/summit.mjs'
import { summitSql } from '../../scripts/summit-demo.mjs'
import * as serverSummit from '../../server/utils/summit'

it('keeps the Summit seed and server constants in sync', () => {
  expect(serverSummit.summitId).toBe(summitId)
  expect(serverSummit.summitTech).toBe(summitTech)
})

it('moves only the QA login pair, reruns without extra jobs and rejects mixed membership', async () => {
  const db = new PGlite()
  const migration = (file: string) => readFileSync('supabase/migrations/' + file + '.sql', 'utf8')
  const sql = summitSql({ QA_LOGIN_EMAIL: 'owner@example.com' }, '2026-12-16')
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users(id uuid primary key, email text);
      create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
      ${migration('20261130120000_init')}
      ${migration('20261201090000_customers')}
      ${migration('20261202120000_jobs_invoices')}
      ${migration('20261203140000_qa_sandbox')}
      ${migration('20261203140100_qa_sandbox_guard')}
      ${migration('20261204120000_partial_payments').split('-- Now each completed')[0]}
      alter table jobs add column rev bigint default 1;
      ${migration('20261208130000_auto_job_skip_deleted').split('-- Soft-delete only')[0]}
      create trigger auto_job_after_approval after insert or update on quotes
        for each row execute function auto_job_for_approval();
      ${migration('20261213200000_job_assignment_alerts')}
      insert into auth.users values(gen_random_uuid(),'owner@example.com'),(gen_random_uuid(),'owner+tech@example.com');
      insert into organizations(name,qa_sandbox) values('QA Sandbox (test data)',true);
      insert into members(org_id,user_id,email,role)
        select o.id,u.id,u.email,case when email like '%+tech%' then 'tech' else 'owner' end::member_role
        from organizations o,auth.users u;
    `)
    await db.exec(sql)
    await db.exec(sql)
    expect((await db.query(`
      select (select count(*) from quotes) quotes, (select count(*) from jobs) jobs,
        (select count(*) from invoices) invoices, (select count(*) from customers) customers,
        (select count(*) from members where org_id='${summitId}') members
    `)).rows).toEqual([{ quotes: 8, jobs: 5, invoices: 2, customers: 8, members: 2 }])
    await db.exec(`
      insert into organizations(name) values('Other fixture');
      insert into members(org_id,user_id,email)
        select o.id,u.id,u.email from organizations o,auth.users u where o.name='Other fixture';
    `)
    await expect(db.exec(sql)).rejects.toThrow('Unexpected QA membership')
    await db.exec('rollback')
  } finally {
    await db.close()
  }
}, 30000)
