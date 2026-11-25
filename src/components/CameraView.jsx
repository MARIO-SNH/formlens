
import { useEffect, useRef, useState } from 'react';

import {
  initializePoseDetection,
  detectPose,
  closePoseDetection,
} from '../ai/poseDetection';

import { calculateAngle } from '../biomechanics/angleCalculator';
import { createRepCounter } from '../biomechanics/movementAnalyzer';
import { createSquatAnalyzer } from '../biomechanics/squatAnalyzer';
import { evaluateExerciseForm } from '../biomechanics/exerciseRules';
import { smoothLandmarks } from '../biomechanics/landmarkSmoothing';

import SkeletonOverlay from './SkeletonOverlay';

const EXERCISES = {
  pushups: {
    id: 'pushups',
    name: 'Push-ups',
    bottom: 100,
    top: 160,
    metric: 'elbow',
    cameraView: 'side',
  },
  widegrippushups: {
    id: 'widePushups',
    name: 'Wide-grip Push-ups',
    bottom: 100,
    top: 160,
    metric: 'elbow',
    cameraView: 'front',
  },
  bentoverrows: {
    id: 'bentOverRows',
    name: 'Bent-over Rows',
    bottom: 100,
    top: 155,
    metric: 'elbow',
    cameraView: 'side',
  },
  reversefly: {
    id: 'reverseFly',
    name: 'Reverse Fly',
    bottom: 25,
    top: 75,
    metric: 'arm',
    cameraView: 'front',
  },
  shoulderpress: {
    id: 'shoulderPress',
    name: 'Shoulder Press',
    bottom: 105,
    top: 155,
    metric: 'elbow',
    cameraView: 'front',
  },
  lateralraises: {
    id: 'lateralRaises',
    name: 'Lateral Raises',
    bottom: 20,
    top: 75,
    metric: 'arm',
    cameraView: 'front',
  },
  bicepcurls: {
    id: 'bicepCurls',
    name: 'Bicep Curls',
    bottom: 70,
    top: 150,
    metric: 'elbow',
    cameraView: 'side',
  },
  overheadtricepextensions: {
    id: 'overheadTricepextensions',
    name: 'Overhead Tricep Extensions',
    bottom: 105,
    top: 155,
    metric: 'elbow',
    cameraView: 'side',
  },
  squats: {
    id: 'squats',
    name: 'Squats',
    metric: 'knee',
    cameraView: 'side',
  },
  lunges: {
    id: 'lunges',
    name: 'Lunges',
    bottom: 100,
    top: 160,
    metric: 'knee',
    cameraView: 'side',
  },
};

const ASSESSABLE_EXERCISES = new Set([
  'pushups',
  'squats',
  'lateralRaises',
  'bicepCurls',
]);

function normalizeExerciseName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z]/g, '');
}

function visiblePoint(landmarks, index) {
  const point = landmarks?.[index];

  if (
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    (point.visibility ?? 1) < 0.3
  ) {
    return null;
  }

  return point;
}

function calculateJointAngles(landmarks) {
  const p = (index) => visiblePoint(landmarks, index);

  return {
    leftKnee: calculateAngle(p(23), p(25), p(27)),
    rightKnee: calculateAngle(p(24), p(26), p(28)),
    leftHip: calculateAngle(p(11), p(23), p(25)),
    rightHip: calculateAngle(p(12), p(24), p(26)),
    leftElbow: calculateAngle(p(11), p(13), p(15)),
    rightElbow: calculateAngle(p(12), p(14), p(16)),
    leftArmElevation: calculateAngle(p(23), p(11), p(13)),
    rightArmElevation: calculateAngle(p(24), p(12), p(14)),
    bodyAlignment: calculateAngle(p(11), p(23), p(27)),
  };
}

function getRepetitionAngle(angles, metric) {
  if (metric === 'elbow') {
    return angles.leftElbow ?? angles.rightElbow;
  }

  if (metric === 'arm') {
    return angles.leftArmElevation ?? angles.rightArmElevation;
  }

  if (metric === 'knee') {
    return angles.leftKnee ?? angles.rightKnee;
  }

  return null;
}

function getPositioningInstructions(exercise) {
  const isFront = exercise?.cameraView === 'front';

  if (isFront) {
    return {
      heading: 'Face the camera',
      description:
        'Stand facing directly towards the camera so both sides of your body are visible.',
      tips: [
        'Keep your full body inside the frame.',
        'Keep both arms and legs visible.',
        'Position the camera around waist height.',
        'Make sure the room is well lit.',
      ],
    };
  }

  return {
    heading: 'Stand sideways',
    description:
      'Turn sideways to the camera so your body profile is clearly visible.',
    tips: [
      'Keep your full body inside the frame.',
      'Make sure your feet are visible.',
      'Position the camera around hip height.',
      'Make sure the room is well lit.',
    ],
  };
}

export default function CameraView({ exercise, onBack }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const animationRef = useRef(null);
  const repCounterRef = useRef(null);
  const squatAnalyzerRef = useRef(null);
  const runningRef = useRef(false);
  const previousLandmarksRef = useRef(null);

  const exerciseKey = normalizeExerciseName(exercise);
  const config = EXERCISES[exerciseKey];
  const isSquat = config?.id === 'squats';
  const canAssess = Boolean(
    config && ASSESSABLE_EXERCISES.has(config.id)
  );

  const [cameraStatus, setCameraStatus] = useState('idle');
  const [poseStatus, setPoseStatus] = useState('loading');
  const [poseData, setPoseData] = useState(null);
  const [repetitions, setRepetitions] = useState(0);
  const [formAssessment, setFormAssessment] = useState(null);
  const [showPositionGuide, setShowPositionGuide] = useState(false);
  const [error, setError] = useState('');

  const positioning = getPositioningInstructions(config);

  function resetAnalysis() {
    repCounterRef.current?.reset();
    squatAnalyzerRef.current?.reset();

    previousLandmarksRef.current = null;

    setRepetitions(0);
    setFormAssessment(null);
  }

  useEffect(() => {
    repCounterRef.current =
      config && !isSquat
        ? createRepCounter({
            bottomThreshold: config.bottom,
            topThreshold: config.top,
          })
        : null;

    squatAnalyzerRef.current = isSquat
      ? createSquatAnalyzer()
      : null;

    previousLandmarksRef.current = null;
    setRepetitions(0);
    setFormAssessment(null);
  }, [exerciseKey, isSquat]);

  function stopCamera() {
    runningRef.current = false;

    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    closePoseDetection();
    resetAnalysis();

    setCameraStatus('idle');
    setPoseStatus('loading');
    setPoseData(null);
    setShowPositionGuide(false);
  }

  function runPoseDetection() {
    if (!runningRef.current) return;

    const video = videoRef.current;

    if (!video || video.readyState < 2 || !video.videoWidth) {
      animationRef.current = requestAnimationFrame(runPoseDetection);
      return;
    }

    try {
      const result = detectPose(video);

      if (result?.landmarks?.length >= 33) {
        const smoothedLandmarks = smoothLandmarks(
          previousLandmarksRef.current,
          result.landmarks,
          0.35,
          0.3
        );

        previousLandmarksRef.current = smoothedLandmarks;

        const smoothedPose = {
          ...result,
          landmarks: smoothedLandmarks,
        };

        setPoseData(smoothedPose);
        setPoseStatus('detected');

        const angles = calculateJointAngles(smoothedLandmarks);

        if (isSquat && squatAnalyzerRef.current) {
          const squatResult = squatAnalyzerRef.current.update(
            smoothedLandmarks,
            performance.now()
          );

          setRepetitions(squatResult.repetitions);

          setFormAssessment({
            features: squatResult.completedRep
              ? {
                  squatDepth: {
                    status:
                      squatResult.completedRep.checks.depth ===
                      'needs-attention'
                        ? 'warning'
                        : 'good',
                  },
                  heelLift: {
                    status:
                      squatResult.completedRep.checks.heel ===
                      'possible-heel-lift'
                        ? 'warning'
                        : 'good',
                  },
                }
              : {},
            feedback: squatResult.completedRep?.feedback || [],
            measurements: squatResult.measurements || null,
            valid: squatResult.valid,
          });
        } else if (config) {
          const angle = getRepetitionAngle(angles, config.metric);
          const repResult = repCounterRef.current?.update(angle);

          if (repResult) {
            setRepetitions(repResult.repetitions);
          }

          if (canAssess) {
            setFormAssessment(
              evaluateExerciseForm({
                exerciseId: config.id,
                angles,
                landmarks: smoothedLandmarks,
                cameraView: config.cameraView,
              })
            );
          } else {
            setFormAssessment(null);
          }
        }
      } else {
        previousLandmarksRef.current = null;
        setPoseData(null);
        setPoseStatus('not-detected');
      }
    } catch (err) {
      console.error('Pose detection error:', err);

      setPoseStatus('error');
      setError(
        'Body tracking stopped unexpectedly. Stop and restart the camera.'
      );

      runningRef.current = false;
      return;
    }

    animationRef.current = requestAnimationFrame(runPoseDetection);
  }

  async function startCamera() {
    try {
      setError('');
      setPoseData(null);
      resetAnalysis();

      setPoseStatus('loading');
      setCameraStatus('loading');
      setShowPositionGuide(false);

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera access is not supported by this browser.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: 'user',
        },
        audio: false,
      });

      streamRef.current = stream;
      setCameraStatus('active');
      setShowPositionGuide(true);
    } catch (err) {
      console.error('Camera error:', err);

      setCameraStatus('idle');
      setShowPositionGuide(false);

      setError(
        err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access in your browser settings.'
          : err.message || 'Unable to access the camera.'
      );
    }
  }

  useEffect(() => {
    if (cameraStatus !== 'active') return undefined;

    let cancelled = false;

    async function initialize() {
      try {
        const video = videoRef.current;

        if (!video || !streamRef.current) return;

        video.srcObject = streamRef.current;
        await video.play();
        await initializePoseDetection();

        if (cancelled || !streamRef.current) {
          closePoseDetection();
          return;
        }

        runningRef.current = true;
        runPoseDetection();
      } catch (err) {
        console.error('Pose initialization error:', err);

        if (!cancelled) {
          setPoseStatus('error');
          setError(
            'Could not initialize body tracking. Please stop and try again.'
          );
        }
      }
    }

    initialize();

    return () => {
      cancelled = true;
      runningRef.current = false;

      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
    };
  }, [cameraStatus, exerciseKey]);

  useEffect(() => {
    return () => {
      runningRef.current = false;

      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }

      closePoseDetection();
    };
  }, []);

  return (
    <div className="camera-page">
      <button
        className="back-button"
        onClick={() => {
          stopCamera();
          onBack?.();
        }}
      >
        ← Back to exercises
      </button>

      <div className="camera-heading">
        <span className="eyebrow">LIVE WORKOUT SESSION</span>
        <h1>
          {config?.name || exercise}
        </h1>
        <p>Focus on your movement. We'll track your repetitions.</p>
      </div>

      <section className="visual-card camera-session-card">
        <div className="visual-header">
          <span>CAMERA PREVIEW</span>
          <span className="live-tag">
            {cameraStatus === 'active' ? '● LIVE' : '● READY'}
          </span>
        </div>

        <div className="camera-box">
          {cameraStatus === 'active' ? (
            <>
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                style={{
                  display: 'block',
                  width: '100%',
                  height: 'auto',
                  transform: 'scaleX(-1)',
                }}
              />

              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  transform: 'scaleX(-1)',
                  pointerEvents: 'none',
                }}
              >
                <SkeletonOverlay
                  landmarks={poseData?.landmarks}
                  assessment={formAssessment}
                />
              </div>

              {showPositionGuide && (
                <div className="position-guide-overlay">
                  <div className="position-guide-card">
                    <span className="position-guide-eyebrow">
                      BEFORE YOU BEGIN
                    </span>

                    <h2>{positioning.heading}</h2>

                    <p className="position-guide-description">
                      {positioning.description}
                    </p>

                    <div className="position-guide-tips">
                      {positioning.tips.map((tip, index) => (
                        <div className="position-guide-tip" key={tip}>
                          <span>{index + 1}</span>
                          <p>{tip}</p>
                        </div>
                      ))}
                    </div>

                    <div className="position-guide-status">
                      <span
                        className={
                          poseStatus === 'detected'
                            ? 'position-status-dot active'
                            : 'position-status-dot'
                        }
                      />
                      {poseStatus === 'detected'
                        ? 'Body detected'
                        : 'Position yourself in the camera view'}
                    </div>

                    <button
                      className="position-guide-button"
                      onClick={() => setShowPositionGuide(false)}
                    >
                      I'm Ready →
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="camera-placeholder">
              <span className="camera-icon">◎</span>
              <p>
                {cameraStatus === 'loading'
                  ? 'Starting your camera...'
                  : 'Your camera preview will appear here'}
              </p>
            </div>
          )}
        </div>

        <div className="visual-footer">
          <span>
            CAMERA: {cameraStatus === 'active' ? 'ON' : 'OFF'}
          </span>
          <span>
            TRACKING:{' '}
            {poseStatus === 'detected'
              ? 'ACTIVE'
              : poseStatus === 'error'
                ? 'ERROR'
                : 'WAITING'}
          </span>
        </div>
      </section>

      <section className="rep-counter-card">
        <div className="rep-counter-label">COMPLETED REPETITIONS</div>
        <div className="rep-counter-value">{repetitions}</div>
      </section>

      {error && (
        <p className="camera-error">{error}</p>
      )}

      <div className="camera-controls">
        {cameraStatus === 'idle' ? (
          <button
            className="start-camera-button"
            onClick={startCamera}
          >
            Start Camera →
          </button>
        ) : (
          <button
            className="stop-camera-button"
            onClick={stopCamera}
          >
            Stop Camera
          </button>
        )}
      </div>
    </div>
  );
}
