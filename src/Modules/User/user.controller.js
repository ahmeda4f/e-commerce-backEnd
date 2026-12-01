
import bcrypt from "bcryptjs";
import crypto from "crypto";
import User from "../../../DB/Models/user.model.js";
import sendEmailService from "../../services/send-email-service.js";
import jsonwebtoken from "jsonwebtoken";
import nodemailer from "nodemailer";

const SALT_ROUNDS = Number(process.env.SALTINGNUMBER) || 10;

const refreshTokens = new Map();

const generateToken = (payload, expiresIn) => {
  return jsonwebtoken.sign(payload, process.env.SECRET, {
    expiresIn,
  });
};

const sanitizeUser = (user) => {
  const userObject = user.toObject();

  delete userObject.password;
  delete userObject.otp;
  delete userObject.otpExpire;

  return userObject;
};

export const addUser = async (req, res) => {
  const {
    userName,
    email,
    password,
    phoneNumber,
    address,
    age,
  } = req.body;

  const existingUser = await User.findOne({
    $or: [{ email }, { userName }],
  });

  if (existingUser) {
    return res.status(409).json({
      message: "Email or username already in use",
    });
  }

  const hashedPassword = await bcrypt.hash(
    password,
    SALT_ROUNDS
  );

  const newUser = await User.create({
    userName,
    email,
    password: hashedPassword,
    phoneNumber,
    address,
    age,
  });

  const token = generateToken(
    { email, purpose: "email-verification" },
    "15m"
  );

  const isEmailSent = await sendEmailService({
    to: email,
    subject: "Email Verification",
    message: `
      <h2>Please verify your email</h2>
      <a href="${process.env.BASE_URL}/verifyEmail?token=${token}">
        Verify email
      </a>
    `,
  });

  if (!isEmailSent) {
    await User.findByIdAndDelete(newUser._id);

    return res.status(502).json({
      message: "Error sending verification email",
    });
  }

  return res.status(201).json({
    message: "Registration successful. Please verify your email.",
    user: sanitizeUser(newUser),
  });
};

export const verifyEmail = async (req, res) => {
  const { token } = req.query;

  if (!token) {
    return res.status(400).json({
      message: "Verification token is required",
    });
  }

  const decoded = jsonwebtoken.verify(
    token,
    process.env.SECRET
  );

  if (decoded.purpose !== "email-verification") {
    return res.status(401).json({
      message: "Invalid verification token",
    });
  }

  const user = await User.findOneAndUpdate(
    {
      email: decoded.email,
      isEmailVerified: false,
      isDeleted: false,
    },
    {
      $set: { isEmailVerified: true },
    },
    {
      new: true,
    }
  );

  if (!user) {
    return res.status(404).json({
      message: "User not found or already verified",
    });
  }

  return res.status(200).json({
    message: "Email verified successfully",
    user: sanitizeUser(user),
  });
};

export const login = async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({
      message: "Email and password are required",
    });
  }

  const user = await User.findOne({
    email,
    isDeleted: false,
  });

  if (!user) {
    return res.status(401).json({
      message: "Invalid credentials",
    });
  }

  const passwordCorrect = await bcrypt.compare(
    password,
    user.password
  );

  if (!passwordCorrect) {
    return res.status(401).json({
      message: "Invalid credentials",
    });
  }

  if (!user.isEmailVerified) {
    return res.status(403).json({
      message: "Please verify your email first",
    });
  }

  const token = generateToken(
    {
      email: user.email,
      sub: user._id.toString(),
      purpose: "access",
    },
    "15m"
  );

  const refreshToken = generateToken(
    {
      email: user.email,
      sub: user._id.toString(),
      purpose: "refresh",
    },
    "7d"
  );

  if (!refreshTokens.has(user._id.toString())) {
    refreshTokens.set(user._id.toString(), new Set());
  }

  refreshTokens.get(user._id.toString()).add(refreshToken);

  user.isLoggedIn = true;
  await user.save();

  return res.status(200).json({
    message: "Login successful",
    token,
    refreshToken,
  });
};

export const generateAccessToken = async (req, res) => {
  const { refreshToken } = req.body;

  if (!refreshToken) {
    return res.status(400).json({
      message: "Refresh token is required",
    });
  }

  const decoded = jsonwebtoken.verify(
    refreshToken,
    process.env.SECRET
  );

  if (decoded.purpose !== "refresh" || !decoded.sub) {
    return res.status(401).json({
      message: "Invalid refresh token",
    });
  }

  const userId = decoded.sub;
  const userTokens = refreshTokens.get(userId);

  if (!userTokens || !userTokens.has(refreshToken)) {
    return res.status(401).json({
      message: "Invalid or revoked refresh token",
    });
  }

  const user = await User.findById(userId);

  if (!user || user.isDeleted || !user.isEmailVerified) {
    return res.status(401).json({
      message: "User is not authorized",
    });
  }

  const token = generateToken(
    {
      email: user.email,
      sub: user._id.toString(),
      purpose: "access",
    },
    "15m"
  );

  return res.status(200).json({ token });
};

export const getAccountData = async (req, res) => {
  const user = await User.findById(req.userFound._id);

  if (!user || user.isDeleted) {
    return res.status(404).json({
      message: "User not found",
    });
  }

  return res.status(200).json({
    message: "Account data retrieved successfully",
    data: sanitizeUser(user),
  });
};

export const deleteUser = async (req, res) => {
  const userId = req.userFound._id.toString();

  const deletedUser = await User.findByIdAndDelete(userId);

  if (!deletedUser) {
    return res.status(404).json({
      message: "User not found",
    });
  }

  refreshTokens.delete(userId);

  return res.status(200).json({
    message: "User deleted successfully",
  });
};

export const updateUser = async (req, res) => {
  const {
    userName,
    email,
    password,
    phoneNumber,
    address,
    age,
  } = req.body;

  const user = await User.findById(req.userFound._id);

  if (!user || user.isDeleted) {
    return res.status(404).json({
      message: "User not found",
    });
  }

  if (email && email !== user.email) {
    const emailExists = await User.findOne({ email });

    if (emailExists) {
      return res.status(409).json({
        message: "Email already exists",
      });
    }

    user.email = email;
    user.isEmailVerified = false;
  }

  if (userName !== undefined) user.userName = userName;
  if (phoneNumber !== undefined) user.phoneNumber = phoneNumber;
  if (address !== undefined) user.address = address;
  if (age !== undefined) user.age = age;

  if (password) {
    user.password = await bcrypt.hash(
      password,
      SALT_ROUNDS
    );
  }

  const updatedUser = await user.save();

  if (!updatedUser.isEmailVerified) {
    const token = generateToken(
      {
        email: updatedUser.email,
        purpose: "email-verification",
      },
      "15m"
    );

    const isEmailSent = await sendEmailService({
      to: updatedUser.email,
      subject: "Email Verification",
      message: `
        <h2>Please verify your new email</h2>
        <a href="${process.env.BASE_URL}/verifyEmail?token=${token}">
          Verify email
        </a>
      `,
    });

    if (!isEmailSent) {
      return res.status(502).json({
        message: "Profile updated, but verification email failed",
        user: sanitizeUser(updatedUser),
      });
    }
  }

  return res.status(200).json({
    message: "User updated successfully",
    updatedUser: sanitizeUser(updatedUser),
  });
};

export const softDelete = async (req, res) => {
  const user = await User.findOne({
    _id: req.params.userId,
    isDeleted: false,
  });

  if (!user) {
    return res.status(404).json({
      message: "User not found",
    });
  }

  user.isDeleted = true;
  user.isLoggedIn = false;

  await user.save();

  refreshTokens.delete(user._id.toString());

  return res.status(200).json({
    message: "User deleted successfully",
  });
};

export const updatePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({
      message: "Current password and new password are required",
    });
  }

  const user = await User.findById(req.userFound._id);

  if (!user || user.isDeleted) {
    return res.status(404).json({
      message: "User not found",
    });
  }

  const passwordCorrect = await bcrypt.compare(
    currentPassword,
    user.password
  );

  if (!passwordCorrect) {
    return res.status(401).json({
      message: "Current password is incorrect",
    });
  }

  user.password = await bcrypt.hash(
    newPassword,
    SALT_ROUNDS
  );

  await user.save();

  refreshTokens.delete(user._id.toString());

  return res.status(200).json({
    message: "Password updated successfully. Please log in again.",
  });
};

export const forgotPassword = async (req, res) => {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({
      message: "Email is required",
    });
  }

  const user = await User.findOne({
    email,
    isDeleted: false,
  });

  if (!user) {
    return res.status(404).json({
      message: "User not found",
    });
  }

  const otp = crypto.randomInt(100000, 1000000);
  const otpExpire = new Date(Date.now() + 5 * 60 * 1000);

  user.otp = otp;
  user.otpExpire = otpExpire;

  await user.save();

  const transporter = nodemailer.createTransport({
    service: "Gmail",
    auth: {
      user: process.env.EMAIL,
      pass: process.env.PASSWORD,
    },
  });

  try {
    await transporter.sendMail({
      from: process.env.EMAIL,
      to: email,
      subject: "Password Reset OTP",
      text: `Your password reset OTP is ${otp}. It expires in 5 minutes.`,
    });
  } catch (error) {
    user.otp = null;
    user.otpExpire = null;
    await user.save();
    throw error;
  }

  return res.status(200).json({
    message: "Your OTP has been sent to your email",
  });
};

export const resetPassword = async (req, res) => {
  const { password, confirmPassword, otp } = req.body;

  if (!otp || !password || !confirmPassword) {
    return res.status(400).json({
      message: "OTP, password and confirmPassword are required",
    });
  }

  if (password !== confirmPassword) {
    return res.status(400).json({
      message: "Passwords do not match",
    });
  }

  const user = await User.findOne({
    otp: Number(otp),
    otpExpire: { $gt: new Date() },
    isDeleted: false,
  });

  if (!user) {
    return res.status(400).json({
      message: "Invalid or expired OTP",
    });
  }

  user.password = await bcrypt.hash(
    password,
    SALT_ROUNDS
  );

  user.otp = null;
  user.otpExpire = null;
  user.isLoggedIn = false;

  await user.save();

  refreshTokens.delete(user._id.toString());

  return res.status(200).json({
    message: "Password reset successfully",
  });
};
