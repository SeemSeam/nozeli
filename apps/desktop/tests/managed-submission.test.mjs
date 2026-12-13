import test from 'node:test';
import assert from 'node:assert/strict';
import {submissionReceipt} from '../src/renderer/managed-submission.mjs';

test('an ordinary send is not a commission or queue fact; only its own timeline message takes over',()=>{
 const input={result:{accepted:true,jobId:'j'},requestKey:'r'};
 const other=[{speaker:'user',jobId:'other'},{speaker:'agent',jobId:'j'}];
 assert.equal(submissionReceipt(input,[],other).text,'已接收');
 assert.equal(submissionReceipt(input,[{id:'j',status:'queued'}],other).text,'排队中');
 assert.equal(submissionReceipt(input,[],[{speaker:'user',jobId:'j'}]).text,'');
 assert.equal(submissionReceipt({...input,manual:true},[],other).text,'任务已提交');
 assert.equal(submissionReceipt({...input,manual:true},[],[{speaker:'user',taskRequestId:'j'}]).text,'');
});

test('missing task acknowledgement and ambiguous transport faults stay unknown until a matching host fact',()=>{
 const input={manual:true,requestKey:'r'};
 const wrong=[{target:'frontdesk',key:'input:r',id:'front'},{target:'orchestrator',key:'task:other',id:'other'}];
 for(const reply of [{result:{}},{result:{accepted:true}},{result:{jobId:'j'}},{error:{code:'STORAGE_RESULT_UNKNOWN'}},{error:Error('timeout')}]){
  assert.equal(submissionReceipt({...input,...reply},wrong,[]).unknown,true);
  assert.equal(submissionReceipt({...input,...reply},[{target:'orchestrator',key:'task:r',id:'i'}],[]).text,'任务已提交');
 }
 assert.equal(submissionReceipt({...input,error:{code:'INVALID_PAYLOAD'}},[],[]).rejected,true);
 assert.equal(submissionReceipt({...input,result:{accepted:false}},[],[]).rejected,true);
});
test('a mismatched acknowledgement cannot clear the draft by matching a different job',()=>{
 const receipt=submissionReceipt({requestKey:'r',result:{accepted:true,jobId:'other'}},[{target:'frontdesk',key:'input:r',id:'mine'}],[{speaker:'user',jobId:'other'}]);
 assert.equal(receipt.unknown,true);
});
