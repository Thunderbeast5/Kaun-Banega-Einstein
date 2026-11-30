import React, { useState, useRef, useEffect } from 'react';
import { 
  FiAward, FiStar, FiDownload, FiTrendingUp, FiUploadCloud, 
  FiLoader, FiAlertCircle, FiCheck, FiUsers, FiSliders, FiCheckCircle 
} from 'react-icons/fi';
import * as XLSX from 'xlsx';
import { 
  collectionGroup, collection, query, where, getDocs, 
  doc, getDoc, setDoc, writeBatch, serverTimestamp, onSnapshot 
} from 'firebase/firestore';
import { firestore } from '../../lib/firebase';

const AdminResults = () => {
  const [stage, setStage] = useState('idle'); // idle | parsing | fetching | ready | publishing | published
  const [topPerformers, setTopPerformers] = useState([]);
  const [mappedResults, setMappedResults] = useState([]);
  const [totalRowsCount, setTotalRowsCount] = useState(0);
  const [unmatchedAppNumbers, setUnmatchedAppNumbers] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [publishedCount, setPublishedCount] = useState(0);
  const [resultsActiveInControls, setResultsActiveInControls] = useState(false);
  const [togglingControls, setTogglingControls] = useState(false);
  const fileInputRef = useRef(null);

  // Monitor Platform Controls live to show admin if results are currently visible to schools
  useEffect(() => {
    const unsub = onSnapshot(doc(firestore, 'settings', 'platformControls'), (snap) => {
      if (snap.exists()) {
        setResultsActiveInControls(snap.data()?.resultsVisible === true);
      }
    });
    return () => unsub();
  }, []);

  const handleTogglePlatformControls = async (enable) => {
    setTogglingControls(true);
    try {
      await setDoc(doc(firestore, 'settings', 'platformControls'), {
        resultsVisible: enable
      }, { merge: true });
    } catch (err) {
      console.error('Failed to update platform controls:', err);
      alert('Could not update platform controls.');
    } finally {
      setTogglingControls(false);
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setStage('parsing');
    setErrorMsg('');
    setTopPerformers([]);
    setMappedResults([]);
    setUnmatchedAppNumbers([]);

    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const raw = XLSX.utils.sheet_to_json(ws);

      if (!raw.length) throw new Error('File is empty.');

      // Normalize keys to lowercase for finding application number and score
      const rows = raw.map(row => {
        const normalized = {};
        for (const key in row) {
          normalized[key.trim().toLowerCase()] = row[key];
        }
        return normalized;
      });

      // Find the exact column names
      const sampleRow = rows[0];
      const appKey = Object.keys(sampleRow).find(k => k.includes('application') || k.includes('app no') || k === 'id');
      const scoreKey = Object.keys(sampleRow).find(k => k.includes('score') || k.includes('marks'));

      if (!appKey || !scoreKey) {
        throw new Error('Could not find Application Number or Score columns in spreadsheet.');
      }

      // Map rows
      const allRows = rows
        .map(r => ({
          applicationNumber: String(r[appKey] || '').trim(),
          score: Number(r[scoreKey] || 0)
        }))
        .filter(r => r.applicationNumber);

      if (allRows.length === 0) throw new Error('No valid student rows found in the file.');
      setTotalRowsCount(allRows.length);

      setStage('fetching');

      // Fetch all students from Firestore: both school roster and individual students
      const [rosterSnap, indSnap] = await Promise.all([
        getDocs(collectionGroup(firestore, 'roster')),
        getDocs(collection(firestore, 'individual_students'))
      ]);

      const studentDocMap = new Map();
      rosterSnap.forEach(d => {
        const data = d.data();
        const appNo = (data.applicationNumber || d.id).trim().toUpperCase();
        studentDocMap.set(appNo, { ref: d.ref, data, isRoster: true });
      });

      indSnap.forEach(d => {
        const data = d.data();
        const appNo = (data.applicationNumber || d.id).trim().toUpperCase();
        studentDocMap.set(appNo, { ref: d.ref, data, isIndividual: true });
      });

      // Match each row from the Excel file
      const validMatches = [];
      const notFoundList = [];

      for (const row of allRows) {
        const cleanKey = row.applicationNumber.toUpperCase();
        const matched = studentDocMap.get(cleanKey);
        if (matched) {
          validMatches.push({
            applicationNumber: row.applicationNumber,
            score: row.score,
            student: matched.data,
            ref: matched.ref,
          });
        } else {
          notFoundList.push(row.applicationNumber);
        }
      }

      if (validMatches.length === 0) {
        throw new Error('None of the application numbers in the Excel file matched students in the database.');
      }

      // Sort by score descending to assign overall rank
      validMatches.sort((a, b) => b.score - a.score);
      validMatches.forEach((item, index) => {
        item.rank = index + 1;
      });

      // Build Top 6 Winners for the public leaderboard
      const top6 = validMatches.slice(0, 6).map((item, idx) => ({
        rank: idx + 1,
        applicationNumber: item.applicationNumber,
        name: item.student.name || 'Unknown Student',
        school: item.student.schoolName || item.student.school || 'Unknown School',
        region: item.student.taluka || item.student.district || 'Maharashtra',
        marks: item.score,
        image: item.student.photoUrl || null
      }));

      setTopPerformers(top6);
      setMappedResults(validMatches);
      setUnmatchedAppNumbers(notFoundList);
      setStage('ready');

    } catch (err) {
      console.error(err);
      setErrorMsg(err.message || 'Failed to process file.');
      setStage('idle');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const publishResults = async () => {
    if (!mappedResults.length) return;
    setStage('publishing');
    setErrorMsg('');

    try {
      // 1. Batch-write scores into each student's document across all schools
      let batch = writeBatch(firestore);
      let batchCount = 0;

      for (const item of mappedResults) {
        batch.update(item.ref, {
          score: item.score,
          stateRank: item.rank,
          scorePublishedAt: serverTimestamp(),
        });

        batchCount++;
        // Firestore batches accept up to 500 operations
        if (batchCount >= 400) {
          await batch.commit();
          batch = writeBatch(firestore);
          batchCount = 0;
        }
      }

      if (batchCount > 0) {
        await batch.commit();
      }

      // 2. Publish the Top 6 Winners for the public /results leaderboard
      await setDoc(doc(firestore, 'settings', 'topWinners'), {
        winners: topPerformers,
        publishedAt: new Date().toISOString(),
        totalEvaluated: mappedResults.length,
      });

      setPublishedCount(mappedResults.length);
      setStage('published');
    } catch (err) {
      console.error(err);
      setErrorMsg('Failed to publish results. Please verify Firestore admin permissions.');
      setStage('ready');
    }
  };

  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      
      {/* Header & Actions */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
        <div>
          <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight mb-2">Examination Results</h2>
          <p className="text-slate-600 font-medium">Process student scores, publish results to school dashboards, and manage the state leaderboard.</p>
        </div>

        {/* Live Platform Controls Status Pill */}
        <div className="flex items-center gap-3">
          <div className="bg-white border border-slate-200/80 rounded-2xl px-4 py-2.5 flex items-center gap-3 shadow-sm">
            <span className={`w-3 h-3 rounded-full ${resultsActiveInControls ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}`} />
            <div className="text-left text-xs">
              <span className="block font-bold text-slate-900">
                School Dashboards: {resultsActiveInControls ? 'Results Visible' : 'Results Hidden'}
              </span>
              <span className="text-slate-400 font-medium">Controlled via Platform Controls</span>
            </div>
            <button
              onClick={() => handleTogglePlatformControls(!resultsActiveInControls)}
              disabled={togglingControls}
              className={`ml-2 px-3 py-1.5 rounded-xl font-bold text-xs transition-colors cursor-pointer ${
                resultsActiveInControls
                  ? 'bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200'
                  : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
              }`}
            >
              {togglingControls ? 'Updating...' : resultsActiveInControls ? 'Hide from Schools' : 'Show to Schools'}
            </button>
          </div>
        </div>
      </div>

      {/* Upload Zone */}
      <div className="bg-white border border-slate-200 rounded-3xl p-8 shadow-sm mb-10 flex flex-col items-center justify-center text-center">
        <input 
          type="file" 
          accept=".xlsx, .csv" 
          className="hidden" 
          ref={fileInputRef} 
          onChange={handleFileUpload} 
        />
        
        {stage === 'idle' || stage === 'published' ? (
          <>
            <div className="w-16 h-16 bg-blue-50 text-blue-600 rounded-full flex items-center justify-center mb-4">
              <FiUploadCloud className="w-8 h-8" />
            </div>
            <h3 className="text-xl font-bold text-slate-900 mb-2">Upload Master Score Sheet</h3>
            <p className="text-slate-500 mb-6 max-w-lg leading-relaxed text-sm">
              Upload an Excel (.xlsx) file with columns for <b>Application Number</b> and <b>Score</b>. 
              The system will match all students in the database, push marks directly to their respective school dashboards, and calculate the Top 6 state finalists.
            </p>
            <button 
              onClick={() => fileInputRef.current?.click()}
              className="bg-slate-900 hover:bg-slate-800 text-white px-8 py-3 rounded-full font-bold shadow-md transition-all cursor-pointer"
            >
              Select Master Excel File
            </button>

            {stage === 'published' && (
              <div className="mt-6 p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 max-w-lg text-sm">
                <p className="font-bold flex items-center justify-center gap-2 mb-1">
                  <FiCheck className="w-5 h-5 text-emerald-600" /> Results published successfully!
                </p>
                <p className="text-xs text-emerald-700 font-medium">
                  Updated marks for <b>{publishedCount}</b> students across their respective school dashboards.
                  {!resultsActiveInControls && ' (Currently hidden from schools until turned ON in Platform Controls above).'}
                </p>
              </div>
            )}
          </>
        ) : stage === 'parsing' || stage === 'fetching' || stage === 'publishing' ? (
          <div className="py-10 flex flex-col items-center">
            <FiLoader className="w-10 h-10 text-blue-600 animate-spin mb-4" />
            <p className="font-bold text-slate-900 text-lg">
              {stage === 'parsing' && 'Analyzing spreadsheet...'}
              {stage === 'fetching' && 'Retrieving all school student rosters from database...'}
              {stage === 'publishing' && 'Saving scores to all student documents and school dashboards...'}
            </p>
            <p className="text-slate-400 text-sm mt-1">Please keep this tab open while database writes complete.</p>
          </div>
        ) : (
          <div className="w-full">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mb-6">
              <div className="text-left">
                <h3 className="text-xl font-bold text-slate-900">Score Sheet Analyzed</h3>
                <div className="flex items-center gap-3 mt-1.5 text-xs font-bold">
                  <span className="text-slate-600 bg-slate-100 px-3 py-1 rounded-full">
                    Total in Excel: {totalRowsCount}
                  </span>
                  <span className="text-emerald-700 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-200">
                    Matched in Database: {mappedResults.length}
                  </span>
                  {unmatchedAppNumbers.length > 0 && (
                    <span className="text-amber-700 bg-amber-50 px-3 py-1 rounded-full border border-amber-200">
                      Unmatched: {unmatchedAppNumbers.length}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex gap-3">
                <button 
                  onClick={() => setStage('idle')}
                  className="px-5 py-2 text-slate-600 font-bold border border-slate-200 rounded-full hover:bg-slate-50 cursor-pointer text-sm"
                >
                  Cancel
                </button>
                <button 
                  onClick={publishResults}
                  className="px-6 py-2.5 bg-blue-700 hover:bg-blue-800 text-white font-bold rounded-full shadow-md flex items-center gap-2 cursor-pointer text-sm"
                >
                  <FiTrendingUp className="w-4 h-4" /> Publish Results to All School Dashboards
                </button>
              </div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mt-6 p-4 bg-red-50 text-red-700 rounded-xl flex items-start gap-3 text-left w-full max-w-2xl">
            <FiAlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="font-bold text-sm">{errorMsg}</p>
          </div>
        )}
      </div>

      {/* Main Leaderboard Table Preview */}
      {(stage === 'ready' || stage === 'publishing') && topPerformers.length > 0 && (
        <div className="relative rounded-[2rem] border border-white/60 shadow-sm bg-blue-50 overflow-hidden">
          <div className="absolute inset-0 bg-white/40 backdrop-blur-md z-0" />
          <div className="relative z-10 p-4 sm:p-8">
            <div className="overflow-x-auto rounded-xl border border-slate-100 bg-white shadow-sm">
              <table className="w-full text-left border-collapse min-w-[700px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="pb-3 pt-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">Rank</th>
                    <th className="pb-3 pt-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">Photo</th>
                    <th className="pb-3 pt-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">Student Details</th>
                    <th className="pb-3 pt-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">School & Region</th>
                    <th className="pb-3 pt-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider text-right">Final Score</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {topPerformers.map((student, i) => (
                    <tr key={i} className={`border-b border-slate-50 transition-colors ${student.rank <= 3 ? 'bg-amber-50/30' : 'hover:bg-slate-50'}`}>
                      <td className="py-4 px-5">
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center font-black ${
                          student.rank === 1 ? 'bg-amber-400 text-white shadow-sm' :
                          student.rank === 2 ? 'bg-slate-300 text-slate-700 shadow-sm' :
                          student.rank === 3 ? 'bg-orange-300 text-orange-900 shadow-sm' :
                          'bg-slate-100 text-slate-500'
                        }`}>
                          {student.rank}
                        </div>
                      </td>
                      <td className="py-4 px-5">
                        {student.image ? (
                          <img src={student.image} alt={student.name} className="w-10 h-10 rounded-full object-cover border border-slate-200" />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-slate-200" />
                        )}
                      </td>
                      <td className="py-4 px-5">
                        <p className="font-bold text-slate-900">{student.name}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{student.applicationNumber}</p>
                      </td>
                      <td className="py-4 px-5">
                        <p className="font-semibold text-slate-700">{student.school}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{student.region}</p>
                      </td>
                      <td className="py-4 px-5 text-right">
                        <span className="font-black text-blue-700 text-lg">{student.marks}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminResults;