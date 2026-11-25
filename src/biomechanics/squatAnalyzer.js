
import { calculateAngle } from './angleCalculator';

const VISIBILITY = 0.65;

const LANDMARK = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
  leftHeel: 29,
  rightHeel: 30,
  leftFoot: 31,
  rightFoot: 32,
};

function point(landmarks, index) {
  const p = landmarks?.[index];

  if (
    !p ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y) ||
    (p.visibility ?? 1) < VISIBILITY
  ) return null;

  return p;
}

function distance(a, b) {
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null;
}

function angleFromVertical(shoulder, hip) {
  if (!shoulder || !hip) return null;

  return Number((
    Math.atan2(
      Math.abs(shoulder.x - hip.x),
      Math.abs(shoulder.y - hip.y)
    ) * 180 / Math.PI
  ).toFixed(1));
}

function selectSide(landmarks) {
  const left = [
    LANDMARK.leftShoulder, LANDMARK.leftHip, LANDMARK.leftKnee,
    LANDMARK.leftAnkle, LANDMARK.leftHeel, LANDMARK.leftFoot,
  ];

  const right = [
    LANDMARK.rightShoulder, LANDMARK.rightHip, LANDMARK.rightKnee,
    LANDMARK.rightAnkle, LANDMARK.rightHeel, LANDMARK.rightFoot,
  ];

  const score = (indices) => indices.reduce((sum, index) => {
    const p = landmarks?.[index];
    return sum + (
      p && Number.isFinite(p.x) && Number.isFinite(p.y)
        ? (p.visibility ?? 1)
        : 0
    );
  }, 0);

  return score(left) >= score(right) ? 'left' : 'right';
}

function readSide(landmarks, side) {
  const ids = side === 'left'
    ? {
        shoulder: LANDMARK.leftShoulder,
        hip: LANDMARK.leftHip,
        knee: LANDMARK.leftKnee,
        ankle: LANDMARK.leftAnkle,
        heel: LANDMARK.leftHeel,
        foot: LANDMARK.leftFoot,
      }
    : {
        shoulder: LANDMARK.rightShoulder,
        hip: LANDMARK.rightHip,
        knee: LANDMARK.rightKnee,
        ankle: LANDMARK.rightAnkle,
        heel: LANDMARK.rightHeel,
        foot: LANDMARK.rightFoot,
      };

  return Object.fromEntries(
    Object.entries(ids).map(([name, index]) => [
      name,
      point(landmarks, index),
    ])
  );
}

function footAngle(heel, toe) {
  if (!heel || !toe) return null;
  return Math.atan2(toe.y - heel.y, toe.x - heel.x) * 180 / Math.PI;
}

export function createSquatAnalyzer(options = {}) {
  const settings = {
    topAngle: options.topAngle ?? 150,
    bottomAngle: options.bottomAngle ?? 105,
    confirmationFrames: options.confirmationFrames ?? 3,
    minimumRepDurationMs: options.minimumRepDurationMs ?? 500,
    maximumRepDurationMs: options.maximumRepDurationMs ?? 15000,
    heelLiftToleranceDegrees: options.heelLiftToleranceDegrees ?? 8,
    depthToleranceDegrees: options.depthToleranceDegrees ?? 5,
  };

  let phase = 'waiting';
  let reps = 0;
  let bottomFrames = 0;
  let topFrames = 0;
  let repStartTime = null;
  let repBottomAngle = null;
  let repMaxTorsoLean = null;
  let repHeelDeviation = 0;
  let baselineFootAngle = null;
  let baselineSamples = [];
  let completedSamples = [];

  function reset() {
    phase = 'waiting';
    reps = 0;
    bottomFrames = 0;
    topFrames = 0;
    repStartTime = null;
    repBottomAngle = null;
    repMaxTorsoLean = null;
    repHeelDeviation = 0;
    baselineFootAngle = null;
    baselineSamples = [];
    completedSamples = [];
  }

  function update(landmarks, timestamp = performance.now()) {
    const side = selectSide(landmarks);
    const joints = readSide(landmarks, side);

    const required = [
      joints.shoulder,
      joints.hip,
      joints.knee,
      joints.ankle,
      joints.heel,
      joints.foot,
    ];

    if (required.some((p) => !p)) {
      bottomFrames = 0;
      topFrames = 0;

      return {
        valid: false,
        phase,
        repetitions: reps,
        side,
        message: 'Keep your full side profile, including feet, visible.',
        measurements: null,
        completedRep: null,
      };
    }

    const kneeAngle = calculateAngle(
      joints.hip,
      joints.knee,
      joints.ankle
    );

    const torsoLean = angleFromVertical(
      joints.shoulder,
      joints.hip
    );

    const currentFootAngle = footAngle(
      joints.heel,
      joints.foot
    );

    const bodyLength = distance(
      joints.shoulder,
      joints.ankle
    );

    if (
      !Number.isFinite(kneeAngle) ||
      !Number.isFinite(torsoLean) ||
      !Number.isFinite(currentFootAngle) ||
      !Number.isFinite(bodyLength) ||
      bodyLength < 0.15
    ) {
      return {
        valid: false,
        phase,
        repetitions: reps,
        side,
        message: 'Joint measurements are not reliable in this frame.',
        measurements: null,
        completedRep: null,
      };
    }

    // Build a standing foot-angle baseline before the first squat.
    if (phase === 'waiting' && kneeAngle >= settings.topAngle) {
      baselineSamples.push(currentFootAngle);

      if (baselineSamples.length > 45) {
        baselineSamples.shift();
      }

      if (baselineSamples.length >= 12) {
        const sorted = [...baselineSamples].sort((a, b) => a - b);
        baselineFootAngle = sorted[Math.floor(sorted.length / 2)];
        phase = 'standing';
      }
    }

    let completedRep = null;

    if (phase === 'standing' && kneeAngle < settings.topAngle) {
      phase = 'lowering';
      repStartTime = timestamp;
      repBottomAngle = kneeAngle;
      repMaxTorsoLean = torsoLean;
      repHeelDeviation = 0;
      bottomFrames = 0;
      topFrames = 0;
    }

    if (phase === 'lowering' || phase === 'bottom') {
      repBottomAngle = Math.min(
        repBottomAngle ?? kneeAngle,
        kneeAngle
      );

      repMaxTorsoLean = Math.max(
        repMaxTorsoLean ?? torsoLean,
        torsoLean
      );

      if (baselineFootAngle !== null) {
        repHeelDeviation = Math.max(
          repHeelDeviation,
          Math.abs(currentFootAngle - baselineFootAngle)
        );
      }

      if (kneeAngle <= settings.bottomAngle) {
        bottomFrames += 1;

        if (bottomFrames >= settings.confirmationFrames) {
          phase = 'bottom';
        }
      } else {
        bottomFrames = 0;
      }

      // A shallow repetition can still transition into the rising phase.
      if (
        (phase === 'bottom' || phase === 'lowering') &&
        repBottomAngle !== null &&
        kneeAngle > repBottomAngle + 12
      ) {
        phase = 'rising';
      }
    }

    if (phase === 'rising') {
      repMaxTorsoLean = Math.max(
        repMaxTorsoLean ?? torsoLean,
        torsoLean
      );

      if (baselineFootAngle !== null) {
        repHeelDeviation = Math.max(
          repHeelDeviation,
          Math.abs(currentFootAngle - baselineFootAngle)
        );
      }

      if (kneeAngle >= settings.topAngle) {
        topFrames += 1;
      } else {
        topFrames = 0;
      }

      if (topFrames >= settings.confirmationFrames) {
        const duration = timestamp - (repStartTime ?? timestamp);

        if (
          duration >= settings.minimumRepDurationMs &&
          duration <= settings.maximumRepDurationMs &&
          repBottomAngle !== null
        ) {
          reps += 1;

          const depthMet =
            repBottomAngle <= settings.bottomAngle + settings.depthToleranceDegrees;

          const heelConcern =
            repHeelDeviation > settings.heelLiftToleranceDegrees;

          completedRep = {
            rep: reps,
            durationMs: Math.round(duration),
            minimumKneeAngle: Number(repBottomAngle.toFixed(1)),
            maximumTorsoLean: Number((repMaxTorsoLean ?? 0).toFixed(1)),
            heelAngleChange: Number(repHeelDeviation.toFixed(1)),
            checks: {
              depth: depthMet ? 'within-target' : 'needs-attention',
              heel: heelConcern
                ? 'possible-heel-lift'
                : 'no-large-foot-angle-change',
              torso: 'measured-not-classified',
            },
            feedback: [
              ...(!depthMet
                ? ['Some repetitions did not reach the configured depth target.']
                : []),
              ...(heelConcern
                ? ['A foot-angle change was detected. Check that your heel stays grounded.']
                : []),
            ],
          };

          completedSamples.push(completedRep);
        }

        phase = 'standing';
        repStartTime = null;
        repBottomAngle = null;
        repMaxTorsoLean = null;
        repHeelDeviation = 0;
        bottomFrames = 0;
        topFrames = 0;
      }
    }

    const message = {
      waiting: 'Stand tall to establish your starting position.',
      standing: 'Ready. Begin your squat.',
      lowering: 'Lower with control.',
      bottom: 'Bottom position reached. Drive back up.',
      rising: 'Drive back up to standing.',
    }[phase] || 'Continue your movement.';

    return {
      valid: true,
      phase,
      repetitions: reps,
      side,
      message: completedRep ? 'Repetition completed.' : message,
      baselineReady: baselineFootAngle !== null,
      measurements: {
        kneeAngle: Number(kneeAngle.toFixed(1)),
        torsoLean: Number(torsoLean.toFixed(1)),
        footAngle: Number(currentFootAngle.toFixed(1)),
      },
      completedRep,
    };
  }

  function getReport() {
    const depthIssues = completedSamples.filter(
      (rep) => rep.checks.depth === 'needs-attention'
    ).length;

    const heelIssues = completedSamples.filter(
      (rep) => rep.checks.heel === 'possible-heel-lift'
    ).length;

    return {
      repetitions: reps,
      assessedRepetitions: completedSamples.length,
      depthIssues,
      possibleHeelIssues: heelIssues,
      feedback: [
        ...(depthIssues
          ? ['Some repetitions did not reach the configured depth target.']
          : []),
        ...(heelIssues
          ? ['Foot-angle changes were observed. Review heel contact in the video.']
          : []),
        ...(!depthIssues && !heelIssues
          ? ['No configured depth or foot-angle warning was detected.']
          : []),
      ],
      samples: [...completedSamples],
    };
  }

  return { update, reset, getReport };
}

export default createSquatAnalyzer;
