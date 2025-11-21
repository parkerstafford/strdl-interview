import React, { useState, useEffect } from 'react';
import { createClient } from '@supabase/supabase-js';
import { Search, Upload, FileText, Loader, AlertCircle, CheckCircle, X, Download } from 'lucide-react';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export default function PDFOCRSearch() {
  const [documents, setDocuments] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [activeTab, setActiveTab] = useState('upload');
  const [uploadProgress, setUploadProgress] = useState(0);

  useEffect(() => {
    loadDocuments();
  }, []);

  useEffect(() => {
    const debounceTimer = setTimeout(() => {
      handleSearch();
    }, 300); 

    return () => clearTimeout(debounceTimer);
  }, [searchQuery, documents]);

  const loadDocuments = async () => {
    try {
      const { data, error } = await supabase
        .from('documents')
        .select('*')
        .order('created_at', { ascending: false });
      
      if (error) throw error;
      setDocuments(data || []);
    } catch (err) {
      setError('Failed to load documents: ' + err.message);
    }
  };

  const uploadFileToStorage = async (file) => {
    const fileExt = file.name.split('.').pop();
    const fileName = `${Date.now()}-${Math.random().toString(36).substring(7)}.${fileExt}`;
    const filePath = `pdfs/${fileName}`;

    const { data, error } = await supabase.storage
      .from('documents')
      .upload(filePath, file, {
        cacheControl: '3600',
        upsert: false
      });

    if (error) throw error;
    return filePath;
  };

  const getPublicUrl = (filePath) => {
    const { data } = supabase.storage
      .from('documents')
      .getPublicUrl(filePath);
    return data.publicUrl;
  };

  const processOCR = async (file) => {
    setIsProcessing(true);
    setOcrProgress(0);
    setUploadProgress(0);
    setError(null);

    try {
      setUploadProgress(10);
      const filePath = await uploadFileToStorage(file);
      const fileUrl = getPublicUrl(filePath);
      setUploadProgress(20);

      const pdfjsLib = window['pdfjs-dist/build/pdf'];
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

      const Tesseract = window.Tesseract;

      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      
      let fullText = '';
      const totalPages = pdf.numPages;
      setUploadProgress(30);

      for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        const viewport = page.getViewport({ scale: 2.0 });
        
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        await page.render({ canvasContext: context, viewport: viewport }).promise;

        const { data: { text } } = await Tesseract.recognize(
          canvas.toDataURL(),
          'eng',
          {
            logger: (m) => {
              if (m.status === 'recognizing text') {
                const baseProgress = 30;
                const ocrRange = 60;
                const pageProgress = ((pageNum - 1) / totalPages) * ocrRange;
                const currentProgress = (m.progress * ocrRange) / totalPages;
                setOcrProgress(Math.round(baseProgress + pageProgress + currentProgress));
              }
            }
          }
        );

        fullText += `\n--- Page ${pageNum} ---\n${text}\n`;
        const progressPercent = 30 + Math.round((pageNum / totalPages) * 60);
        setOcrProgress(progressPercent);
        setUploadProgress(progressPercent);
      }

      setUploadProgress(95);

      const doc = {
        filename: file.name,
        content: fullText,
        file_path: filePath,
        file_url: fileUrl,
        page_count: totalPages,
        file_size: file.size,
        created_at: new Date().toISOString()
      };

      const { data, error } = await supabase
        .from('documents')
        .insert([doc])
        .select();

      if (error) throw error;

      setDocuments([data[0], ...documents]);
      setUploadProgress(100);
      setSuccess(`Successfully processed ${file.name} (${totalPages} pages)`);
      setActiveTab('search');
      
      await loadDocuments();
    } catch (err) {
      setError('Processing failed: ' + err.message);
      console.error('Error details:', err);
    } finally {
      setIsProcessing(false);
      setOcrProgress(0);
      setUploadProgress(0);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (file.type !== 'application/pdf') {
      setError('Please upload a PDF file');
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      setError('File size must be less than 10MB');
      return;
    }

    processOCR(file);
  };

  const handleSearch = async (query = searchQuery) => {
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('documents')
        .select('*')
        .textSearch('content', query, {
          type: 'websearch',
          config: 'english'
        });

      if (error) {
        clientSideSearch(query);
        return;
      }

      const results = data.map(doc => {
        const content = doc.content.toLowerCase();
        const q = query.toLowerCase();
        const index = content.indexOf(q);
        
        const start = Math.max(0, index - 100);
        const end = Math.min(content.length, index + q.length + 100);
        const snippet = doc.content.substring(start, end);

        return {
          ...doc,
          snippet,
          relevance: (content.match(new RegExp(q, 'gi')) || []).length
        };
      }).sort((a, b) => b.relevance - a.relevance);

      setSearchResults(results);
    } catch (err) {
      setError('Search failed: ' + err.message);
      clientSideSearch(query);
    }
  };

  const clientSideSearch = (query = searchQuery) => {
    const q = query.toLowerCase();
    const results = documents
      .map(doc => {
        const content = doc.content.toLowerCase();
        const index = content.indexOf(q);
        
        if (index === -1) return null;

        const start = Math.max(0, index - 100);
        const end = Math.min(content.length, index + q.length + 100);
        const snippet = doc.content.substring(start, end);

        return {
          ...doc,
          snippet,
          relevance: (content.match(new RegExp(q, 'gi')) || []).length
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.relevance - a.relevance);

    setSearchResults(results);
  };

  const deleteDocument = async (id, filePath) => {
    try {
      if (filePath) {
        await supabase.storage
          .from('documents')
          .remove([filePath]);
      }

      const { error } = await supabase
        .from('documents')
        .delete()
        .eq('id', id);

      if (error) throw error;
      
      setDocuments(documents.filter(doc => doc.id !== id));
      setSearchResults(searchResults.filter(doc => doc.id !== id));
      setSuccess('Document deleted successfully');
    } catch (err) {
      setError('Failed to delete document: ' + err.message);
    }
  };

  const downloadPDF = (fileUrl, filename) => {
    const link = document.createElement('a');
    link.href = fileUrl;
    link.download = filename;
    link.target = '_blank';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const highlightText = (text, query) => {
    if (!query) return text;
    const parts = text.split(new RegExp(`(${query})`, 'gi'));
    return parts.map((part, i) => 
      part.toLowerCase() === query.toLowerCase() 
        ? <mark key={i} className="bg-yellow-300 px-1 rounded">{part}</mark>
        : part
    );
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100">
      <div className="bg-white border-b border-slate-200 shadow-sm">
        <div className="max-w-6xl mx-auto px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <FileText className="w-8 h-8 text-blue-600" />
              <div>
                <h1 className="text-2xl font-bold text-slate-800">PDF OCR + Search</h1>
              </div>
            </div>
            <div className="bg-green-50 border border-green-200 px-3 py-1 rounded-lg">
              <span className="text-xs font-medium text-green-700">Production Mode</span>
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="max-w-6xl mx-auto px-6 mt-4">
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm text-red-800">{error}</p>
            </div>
            <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {success && (
        <div className="max-w-6xl mx-auto px-6 mt-4">
          <div className="bg-green-50 border border-green-200 rounded-lg p-4 flex items-start gap-3">
            <CheckCircle className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm text-green-800">{success}</p>
            </div>
            <button onClick={() => setSuccess(null)} className="text-green-400 hover:text-green-600">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <div className="max-w-6xl mx-auto px-6 py-8">
        <div className="flex gap-2 mb-6">
          <button
            onClick={() => setActiveTab('upload')}
            className={`px-6 py-3 rounded-lg font-medium transition-all ${
              activeTab === 'upload'
                ? 'bg-white text-blue-600 shadow-md'
                : 'text-slate-600 hover:bg-white/50'
            }`}
          >
            <Upload className="w-4 h-4 inline mr-2" />
            Upload & Process
          </button>
          <button
            onClick={() => setActiveTab('search')}
            className={`px-6 py-3 rounded-lg font-medium transition-all ${
              activeTab === 'search'
                ? 'bg-white text-blue-600 shadow-md'
                : 'text-slate-600 hover:bg-white/50'
            }`}
          >
            <Search className="w-4 h-4 inline mr-2" />
            Search Documents ({documents.length})
          </button>
        </div>

        {activeTab === 'upload' && (
          <div className="bg-white rounded-xl shadow-lg p-8">
            <h2 className="text-xl font-semibold text-slate-800 mb-6">Upload PDF Document</h2>
            
            {!isProcessing ? (
              <label className="block">
                <div className="border-2 border-dashed border-slate-300 rounded-lg p-12 text-center hover:border-blue-400 hover:bg-blue-50/50 transition-all cursor-pointer">
                  <Upload className="w-16 h-16 text-slate-400 mx-auto mb-4" />
                  <p className="text-slate-600 font-medium mb-2">Click to upload PDF</p>
                  <p className="text-sm text-slate-500">Maximum file size: 10MB</p>
                  <p className="text-xs text-slate-400 mt-2">Files are stored securely in Supabase Storage</p>
                </div>
                <input
                  type="file"
                  accept="application/pdf"
                  onChange={handleFileUpload}
                  className="hidden"
                  disabled={isProcessing}
                />
              </label>
            ) : (
              <div className="text-center py-12">
                <Loader className="w-16 h-16 text-blue-600 mx-auto mb-4 animate-spin" />
                <h3 className="text-lg font-semibold text-slate-800 mb-2">Processing PDF...</h3>
                <p className="text-slate-600 mb-4">
                  {uploadProgress < 30 ? 'Uploading to Supabase...' : 'Extracting text using OCR...'}
                </p>
                <div className="max-w-md mx-auto">
                  <div className="bg-slate-200 rounded-full h-3 overflow-hidden">
                    <div
                      className="bg-blue-600 h-full transition-all duration-300"
                      style={{ width: `${Math.max(uploadProgress, ocrProgress)}%` }}
                    />
                  </div>
                  <p className="text-sm text-slate-600 mt-2">{Math.max(uploadProgress, ocrProgress)}% complete</p>
                </div>
              </div>
            )}

            {documents.length > 0 && (
              <div className="mt-8 pt-8 border-t border-slate-200">
                <h3 className="text-lg font-semibold text-slate-800 mb-4">
                  Recently Processed ({documents.length})
                </h3>
                <div className="space-y-3">
                  {documents.slice(0, 5).map(doc => (
                    <div key={doc.id} className="flex items-center justify-between p-4 bg-slate-50 rounded-lg hover:bg-slate-100 transition-colors">
                      <div className="flex items-center gap-3 flex-1">
                        <FileText className="w-5 h-5 text-blue-600" />
                        <div>
                          <p className="font-medium text-slate-800">{doc.filename}</p>
                          <p className="text-sm text-slate-500">
                            {doc.page_count} pages • {(doc.file_size / 1024).toFixed(0)}KB
                          </p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => downloadPDF(doc.file_url, doc.filename)}
                          className="text-blue-500 hover:text-blue-700 p-2"
                          title="Download PDF"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => deleteDocument(doc.id, doc.file_path)}
                          className="text-red-500 hover:text-red-700 p-2"
                          title="Delete document"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'search' && (
          <div className="bg-white rounded-xl shadow-lg p-8">
            <h2 className="text-xl font-semibold text-slate-800 mb-6">Search Documents</h2>
            
            <div className="flex gap-3 mb-6">
              <div className="flex-1 relative">
                <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && handleSearch()}
                  placeholder="Search across all documents..."
                  className="w-full pl-12 pr-4 py-3 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <button
                onClick={handleSearch}
                className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
              >
                Search
              </button>
            </div>

            {searchQuery && searchResults.length > 0 && (
              <div className="mb-4 text-sm text-slate-600">
                Found {searchResults.length} result{searchResults.length !== 1 ? 's' : ''}
              </div>
            )}

            <div className="space-y-4">
              {searchResults.length > 0 ? (
                searchResults.map(result => (
                  <div key={result.id} className="border border-slate-200 rounded-lg p-6 hover:shadow-md transition-shadow">
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-3 flex-1">
                        <FileText className="w-5 h-5 text-blue-600 flex-shrink-0" />
                        <div>
                          <h3 className="font-semibold text-slate-800">{result.filename}</h3>
                          <p className="text-sm text-slate-500">
                            {result.page_count} pages • {result.relevance} match{result.relevance !== 1 ? 'es' : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => downloadPDF(result.file_url, result.filename)}
                        className="text-blue-500 hover:text-blue-700 p-2"
                        title="Download PDF"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="bg-slate-50 rounded p-4 text-sm text-slate-700 leading-relaxed">
                      ...{highlightText(result.snippet, searchQuery)}...
                    </div>
                  </div>
                ))
              ) : searchQuery ? (
                <div className="text-center py-12 text-slate-500">
                  <Search className="w-12 h-12 mx-auto mb-3 opacity-50" />
                  <p>No results found for "{searchQuery}"</p>
                </div>
              ) : (
                <div className="text-center py-12 text-slate-500">
                  <Search className="w-12 h-12 mx-auto mb-3 opacity-50" />
                  <p>Enter a search query to find content across your documents</p>
                  {documents.length === 0 && (
                    <p className="text-xs mt-2">Upload some PDFs to get started!</p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="max-w-6xl mx-auto px-6 pb-8">
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-6">
          <h3 className="font-semibold text-blue-900 mb-2">Database Setup</h3>
          <pre className="bg-blue-900 text-blue-100 p-3 rounded text-xs overflow-x-auto mt-3">
{`CREATE TABLE documents (
  id BIGSERIAL PRIMARY KEY,
  filename TEXT NOT NULL,
  content TEXT NOT NULL,
  file_path TEXT NOT NULL,
  file_url TEXT NOT NULL,
  page_count INTEGER,
  file_size INTEGER,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX idx_documents_content ON documents USING gin(to_tsvector('english', content));`}
          </pre>
        </div>
      </div>

      <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
      <script src="https://cdn.jsdelivr.net/npm/tesseract.js@4.1.1/dist/tesseract.min.js"></script>
    </div>
  );
}