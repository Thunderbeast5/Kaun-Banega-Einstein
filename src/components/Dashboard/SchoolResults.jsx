import React, { useEffect, useState } from 'react';
import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { 
  FiAward, FiStar, FiDownload, FiSearch, FiFilter, 
  FiLock, FiTrendingUp, FiUser, FiCheckCircle, FiFileText 
} from 'react-icons/fi';
import * as XLSX from 'xlsx';
import { firestore } from '../../lib/firebase';

const SchoolResults = ({ schoolInfo }) => {
  const [resultsVisible, setResultsVisible] = useState(false);
  const [checkingControls, setCheckingControls] = useState(true);
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [gradeFilter, setGradeFilter] = useState('All');
  const [isExporting, setIsExporting] = useState(false);

  // 1. Listen to Platform Controls to determine if results are officially active
  useEffect(() => {
    const unsub = onSnapshot(
      doc(firestore, 'settings', 'platformControls'),
      (snap) => {
        const data = snap.exists() ? snap.data() : {};
        setResultsVisible(data.resultsVisible === true);
        setCheckingControls(false);
      },
      (error) => {
        console.error('Failed to load platform controls for school results:', error);
        setResultsVisible(false);
        setCheckingControls(false);
      }
    );

    return () => unsub();
  }, []);

  // 2. Load school students when results are visible
  useEffect(() => {
    if (!resultsVisible || !schoolInfo?.udise) {
      if (!checkingControls) setLoading(false);
      return;
    }

    let isMounted = true;

    const loadSchoolResults = async () => {
      setLoading(true);
      try {
        const udiseStr = String(schoolInfo.udise);
        const rosterRef = collection(doc(firestore, 'students', udiseStr), 'roster');
        const rosterSnap = await getDocs(rosterRef);

        const list = [];
        rosterSnap.forEach((docSnap) => {
          const d = docSnap.data();
          list.push({
            id: docSnap.id,
            ...d,
            applicationNumber: d.applicationNumber || docSnap.id,
          });
        });

        // Also fetch individual students registered under this school's UDISE
        try {
          const indRef = collection(firestore, 'individual_students');
          const indQuery = query(indRef, where('udise', '==', udiseStr));
          const indSnap = await getDocs(indQuery);
          indSnap.forEach((docSnap) => {
            const d = docSnap.data();
            list.push({
              id: docSnap.id,
              ...d,
              applicationNumber: d.applicationNumber || docSnap.id,
              isIndividual: true,
            });
          });
        } catch (indErr) {
          console.warn('Could not fetch individual students for school results:', indErr);
        }

        if (isMounted) {
          setStudents(list);
        }
      } catch (err) {
        console.error('Failed to load school results:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadSchoolResults();

    return () => {
      isMounted = false;
    };
  }, [resultsVisible, schoolInfo?.udise, checkingControls]);

  // Handle Export to Excel
  const handleExport = () => {
    if (studentsWithScores.length === 0) {
      alert('No student results available to export yet.');
      return;
    }

    setIsExporting(true);
    try {
      const rows = studentsWithScores.map((s) => ({
        'School Rank': s.schoolRank,
        'Application Number': s.applicationNumber,
        'Roll Number': s.rollNumber || s.rollNo || '—',
        'Student Name': s.name || '—',
        'Class': s.grade ? `${s.grade}th` : '—',
        'Division': s.division || '—',
        'Marks Scored': s.score ?? 'N/A',
        'State Rank': s.stateRank || '—',
        'Parent Name': s.parentName || '—',
        'Contact Number': s.mobile || s.phone || '—',
        'School Name': schoolInfo.name || schoolInfo.schoolName || '—',
        'School UDISE': schoolInfo.udise || '—',
      }));

      const worksheet = XLSX.utils.json_to_sheet(rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'School Results');

      const cleanSchoolName = (schoolInfo.name || 'School').replace(/[^a-zA-Z0-9]/g, '_');
      XLSX.writeFile(workbook, `KBE_Results_${cleanSchoolName}.xlsx`);
    } catch (err) {
      console.error('Export error:', err);
      alert('Failed to generate results spreadsheet.');
    } finally {
      setIsExporting(false);
    }
  };

  // ── Locked State: Results not turned on in platform controls ─────────────────
  if (!checkingControls && !resultsVisible) {
    return (
      <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
        <div className="mb-10">
          <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight mb-2">Examination Results</h2>
          <p className="text-slate-600 font-medium">Official performance and marks for your registered students.</p>
        </div>

        <div className="relative rounded-[2.5rem] border border-white/70 shadow-sm bg-white/80 backdrop-blur-md p-10 sm:p-14 text-center max-w-3xl mx-auto overflow-hidden">
          <div className="w-20 h-20 bg-amber-50 rounded-3xl border border-amber-200/60 flex items-center justify-center mx-auto mb-6 text-amber-600 shadow-sm">
            <FiLock className="w-9 h-9" />
          </div>

          <span className="inline-block px-3.5 py-1 rounded-full bg-amber-100 text-amber-800 font-bold text-xs uppercase tracking-wider mb-3">
            Results Phase Pending
          </span>

          <h3 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mb-3">
            Results Not Yet Released
          </h3>

          <p className="text-slate-600 font-medium max-w-lg mx-auto leading-relaxed mb-6 text-sm sm:text-base">
            The examination results for Kaun Banega Einstein have not been made active yet by the central administration. Once results are declared, your institution's scores, student ranks, and downloadable mark sheets will automatically appear right here.
          </p>

          <div className="inline-flex items-center gap-2 bg-slate-50 border border-slate-200/80 px-4 py-2 rounded-xl text-xs font-bold text-slate-500">
            <span>Institution:</span>
            <span className="text-slate-900">{schoolInfo?.name || 'Your School'}</span>
            <span className="font-mono text-blue-700">({schoolInfo?.udise})</span>
          </div>
        </div>
      </div>
    );
  }

  // Rank students with scores
  const evaluatedStudents = students.filter(
    (s) => s.score !== undefined && s.score !== null && !isNaN(Number(s.score))
  );

  // Sort descending by score to assign local school rank
  evaluatedStudents.sort((a, b) => Number(b.score) - Number(a.score));
  evaluatedStudents.forEach((s, idx) => {
    s.schoolRank = idx + 1;
  });

  const studentsWithScores = evaluatedStudents;

  // Filtered list based on search and grade
  const filteredStudents = studentsWithScores.filter((s) => {
    const matchesSearch =
      !search ||
      s.name?.toLowerCase().includes(search.toLowerCase()) ||
      s.applicationNumber?.toLowerCase().includes(search.toLowerCase()) ||
      String(s.rollNumber || s.rollNo || '').toLowerCase().includes(search.toLowerCase());

    const studentGrade = String(s.grade ?? '').replace(/[^0-9]/g, '');
    const matchesGrade = gradeFilter === 'All' || studentGrade === String(gradeFilter);

    return matchesSearch && matchesGrade;
  });

  // Calculate summary metrics
  const totalEvaluated = studentsWithScores.length;
  const highestScore = totalEvaluated > 0 ? Math.max(...studentsWithScores.map((s) => Number(s.score))) : 0;
  const averageScore = totalEvaluated > 0
    ? (studentsWithScores.reduce((acc, curr) => acc + Number(curr.score), 0) / totalEvaluated).toFixed(1)
    : 0;
  const topStudent = totalEvaluated > 0 ? studentsWithScores[0] : null;

  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 pb-16">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold uppercase tracking-wider mb-2 border border-emerald-200 shadow-xs">
            <FiCheckCircle className="w-3.5 h-3.5" />
            <span>Official Results Declared</span>
          </div>
          <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight mb-2">School Examination Results</h2>
          <p className="text-slate-600 font-medium">Review and download the evaluated scores for {schoolInfo?.name || 'your institution'}.</p>
        </div>

        <div>
          <button
            onClick={handleExport}
            disabled={isExporting || totalEvaluated === 0}
            className="flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white px-6 py-3 rounded-full text-sm font-bold transition-all shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <FiDownload className="w-4 h-4" />
            <span>{isExporting ? 'Exporting...' : 'Export School Results (.xlsx)'}</span>
          </button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
        <div className="relative rounded-2xl border border-white/70 shadow-sm bg-white/80 backdrop-blur-md p-6">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Students Evaluated</p>
          <div className="flex items-baseline justify-between">
            <h3 className="text-3xl font-black text-slate-900">{totalEvaluated}</h3>
            <span className="text-xs font-bold text-slate-500">of {students.length} Registered</span>
          </div>
        </div>

        <div className="relative rounded-2xl border border-white/70 shadow-sm bg-white/80 backdrop-blur-md p-6">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">School Highest Score</p>
          <div className="flex items-baseline justify-between">
            <h3 className="text-3xl font-black text-blue-700">{highestScore}</h3>
            <span className="text-xs font-bold text-amber-600 bg-amber-50 px-2 py-0.5 rounded-md">Top Mark</span>
          </div>
        </div>

        <div className="relative rounded-2xl border border-white/70 shadow-sm bg-white/80 backdrop-blur-md p-6">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">School Average Score</p>
          <div className="flex items-baseline justify-between">
            <h3 className="text-3xl font-black text-slate-900">{averageScore}</h3>
            <span className="text-xs font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-md">Avg Marks</span>
          </div>
        </div>

        <div className="relative rounded-2xl border border-white/70 shadow-sm bg-blue-100/70 backdrop-blur-md p-6">
          <p className="text-xs font-bold uppercase tracking-wider text-blue-800 mb-1">Top School Ranker</p>
          <div className="truncate">
            <h3 className="text-base font-extrabold text-slate-900 truncate">{topStudent?.name || '—'}</h3>
            <p className="text-xs font-bold text-blue-700 mt-1">
              {topStudent ? `${topStudent.score} Marks (Rank 1)` : 'Awaiting Data'}
            </p>
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <FiSearch className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
          <input
            type="text"
            placeholder="Search by student name, roll number, or application number..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-11 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 shadow-sm font-medium transition-all text-sm"
          />
        </div>

        <div className="relative w-full sm:w-52">
          <FiFilter className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
          <select
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
            className="w-full pl-10 pr-8 py-2.5 bg-white border border-slate-200 rounded-xl text-slate-700 font-bold focus:outline-none focus:ring-2 focus:ring-blue-500/50 shadow-sm appearance-none cursor-pointer text-sm"
          >
            <option value="All">All Classes</option>
            <option value="9">9th Grade</option>
            <option value="10">10th Grade</option>
          </select>
        </div>
      </div>

      {/* Results Table Card */}
      <div className="relative rounded-[2rem] border border-white/60 shadow-sm bg-blue-50 overflow-hidden">
        <div className="absolute inset-0 bg-white/40 backdrop-blur-md z-0" />
        <div className="relative z-10 p-4 sm:p-8">
          {loading ? (
            <div className="space-y-3">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="h-14 bg-white/70 rounded-2xl animate-pulse" />
              ))}
            </div>
          ) : totalEvaluated === 0 ? (
            <div className="py-16 text-center text-slate-500 font-medium">
              <div className="w-16 h-16 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center mx-auto mb-4">
                <FiFileText className="w-7 h-7" />
              </div>
              <h4 className="text-lg font-bold text-slate-800 mb-1">Awaiting Score Publication</h4>
              <p className="text-sm max-w-md mx-auto text-slate-500">
                Results have been activated by the administration, but scores for your institution are currently being uploaded or finalized.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-100 bg-white shadow-sm">
              <table className="w-full text-left border-collapse min-w-[700px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="py-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">School Rank</th>
                    <th className="py-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">Student Name</th>
                    <th className="py-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">Roll No & Class</th>
                    <th className="py-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider">Application No</th>
                    <th className="py-4 px-5 text-xs font-bold text-slate-500 uppercase tracking-wider text-right">Marks Scored</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {filteredStudents.length > 0 ? (
                    filteredStudents.map((student) => {
                      const isTopRank = student.schoolRank <= 3;
                      return (
                        <tr
                          key={student.id}
                          className={`border-b border-slate-50 transition-colors ${
                            student.schoolRank === 1
                              ? 'bg-amber-50/40 hover:bg-amber-50/70'
                              : isTopRank
                              ? 'bg-blue-50/30 hover:bg-blue-50/60'
                              : 'hover:bg-slate-50/60'
                          }`}
                        >
                          {/* Rank */}
                          <td className="py-4 px-5">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-8 h-8 rounded-full flex items-center justify-center font-black text-xs ${
                                  student.schoolRank === 1
                                    ? 'bg-amber-400 text-white shadow-sm ring-2 ring-amber-300'
                                    : student.schoolRank === 2
                                    ? 'bg-slate-300 text-slate-800 shadow-sm'
                                    : student.schoolRank === 3
                                    ? 'bg-orange-300 text-orange-900 shadow-sm'
                                    : 'bg-slate-100 text-slate-600 font-bold'
                                }`}
                              >
                                {student.schoolRank}
                              </span>
                              {student.schoolRank === 1 && (
                                <span className="text-[11px] font-bold text-amber-700 bg-amber-100/80 px-2 py-0.5 rounded-full uppercase tracking-wider">
                                  School Topper
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Student Name */}
                          <td className="py-4 px-5">
                            <p className="font-extrabold text-slate-900">{student.name || '—'}</p>
                            {student.parentName && (
                              <p className="text-xs text-slate-400 mt-0.5">Parent: {student.parentName}</p>
                            )}
                          </td>

                          {/* Roll No & Class */}
                          <td className="py-4 px-5">
                            <span className="font-bold text-slate-800">
                              Roll: {student.rollNumber || student.rollNo || '—'}
                            </span>
                            <p className="text-xs text-slate-500 font-medium">
                              {student.grade ? `${student.grade}th Grade` : '—'}
                              {student.division ? ` (${student.division})` : ''}
                            </p>
                          </td>

                          {/* Application Number */}
                          <td className="py-4 px-5 font-mono font-bold text-blue-700 text-xs">
                            {student.applicationNumber}
                          </td>

                          {/* Score */}
                          <td className="py-4 px-5 text-right">
                            <span className="inline-flex items-center px-3 py-1.5 rounded-xl bg-blue-100/80 text-blue-800 font-black text-base shadow-xs">
                              {student.score}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan="5" className="py-12 text-center text-slate-400 font-medium text-sm">
                        No students match your search or filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {!loading && totalEvaluated > 0 && (
            <div className="mt-5 px-2 flex flex-col sm:flex-row items-center justify-between text-sm text-slate-500 gap-2">
              <p>
                Showing <span className="font-bold text-slate-900">{filteredStudents.length}</span> of{' '}
                <span className="font-bold text-slate-900">{studentsWithScores.length}</span> evaluated students
              </p>
              <p className="text-xs text-slate-400">
                Official marks verified by KBE Examination Board
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SchoolResults;
